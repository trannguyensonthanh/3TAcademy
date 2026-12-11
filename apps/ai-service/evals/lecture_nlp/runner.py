"""Bộ thực thi đánh giá thực nghiệm `TextTiling Cosine-Shift` & `MMR Extractive Summarizer` (`evals/lecture_nlp/runner.py`).

Đánh giá trực tiếp module đang chạy trên Production Worker (`src/live_copilot/topic_segmenter.py`, `0` gọi LLM):
- **Dataset:** `24` bài giảng chuyên sâu CNTT trích xuất tự động từ `24` giáo án PDF chính thức của 4 khóa học
  trong `docs/tailieukhoahoc/khoa1..khoa4` (lưu tái lập tại `evals/lecture_nlp/datasets/lecture_chapters_24_vi.jsonl`).
- **Đối chứng gọn 2 cột (Không loãng Version):**
  1. Phân đoạn chương tự động: `Fixed-Interval Baseline (90s)` vs `Proposed TextTiling Cosine-Shift` (`Pk ↓`, `WindowDiff ↓`, `Boundary F1 ↑`).
  2. Tóm tắt bài giảng không dùng LLM: `Lead-4 Extractive Baseline` vs `Proposed MMR Extractive (lambda=0.72)` (`ROUGE-1/2/L ↑`).
- Tích hợp kiểm định thống kê `95% Bootstrap CI` và `Paired Permutation p-value` từ `evals.common_stats`.
"""

from __future__ import annotations

import os

os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
os.environ.setdefault("OMP_NUM_THREADS", "1")

from datetime import datetime, timezone
import json
from pathlib import Path
import re
from typing import Any, Dict, List, Tuple

from evals.common_stats import (
    bootstrap_mean_ci,
    format_ci95,
    format_pvalue,
    paired_permutation_pvalue,
)
from evals.lecture_nlp.metrics import compute_pk_and_windowdiff, compute_rouge_scores
from src.live_copilot.topic_segmenter import (
    segment_topics_cosine_shift,
    summarize_extractive_mmr,
)

SERVICE_ROOT = Path(__file__).resolve().parents[2]
REPO_ROOT = SERVICE_ROOT.parent.parent
RAW_DOCS_DIR = REPO_ROOT / "docs" / "tailieukhoahoc"
DATASET_DIR = Path(__file__).resolve().parent / "datasets"
DATASET_PATH = DATASET_DIR / "lecture_chapters_24_vi.jsonl"
REPORTS_DIR = SERVICE_ROOT / "evals" / "reports"

MAJOR_HEADING_RE = re.compile(
    r"^(?:Phần\s+[1-9]\s*[:.-]|[1-9]\.\s+[^\n]{8,95}(?:\(P[012]\)|—|:)?|(?:I|II|III|IV|V|VI)\.\s+[^\n]{8,95})$"
)
SUB_NOISE_RE = re.compile(r"^Page\s+\d+\s+of\s+\d+$|^3T\s+ACADEMY", re.IGNORECASE)


def _split_into_spoken_utterances(section_text: str, words_per_seg: int = 26) -> List[str]:
    """Chia văn bản mục bài giảng thành các câu thoại tự nhiên (~22–32 từ/đoạn, tương đương ~10–14s lời giảng)."""
    cleaned = re.sub(r"\s+", " ", section_text).strip()
    raw_sents = [s.strip() for s in re.split(r"(?<=[.!?])\s+", cleaned) if len(s.strip()) >= 15]
    utterances: List[str] = []
    buf: List[str] = []
    cur_words = 0
    for s in raw_sents:
        w_cnt = len(s.split())
        if cur_words + w_cnt > words_per_seg and cur_words >= 14:
            utterances.append(" ".join(buf))
            buf = [s]
            cur_words = w_cnt
        else:
            buf.append(s)
            cur_words += w_cnt
    if buf:
        if utterances and cur_words < 10:
            utterances[-1] = f"{utterances[-1]} {' '.join(buf)}"
        else:
            utterances.append(" ".join(buf))
    return utterances


def build_or_load_lecture_dataset(force_rebuild: bool = False) -> List[Dict[str, Any]]:
    """Trích xuất 24 bài giảng chuẩn từ PDF giáo án hoặc nạp từ tệp JSONL đã đóng gói."""
    DATASET_DIR.mkdir(parents=True, exist_ok=True)
    if DATASET_PATH.exists() and not force_rebuild:
        rows = [
            json.loads(line)
            for line in DATASET_PATH.read_text(encoding="utf-8").splitlines()
            if line.strip()
        ]
        if len(rows) >= 20:
            return rows

    try:
        import pymupdf as pdf_lib  # type: ignore[import-not-found]
    except ImportError:
        import fitz as pdf_lib  # type: ignore[import-not-found]

    pdfs = sorted(RAW_DOCS_DIR.rglob("*.pdf"))
    records: List[Dict[str, Any]] = []

    for idx, pdf_path in enumerate(pdfs, start=1):
        doc = pdf_lib.open(str(pdf_path))
        lines: List[str] = []
        for page in doc:
            for raw_ln in page.get_text().splitlines():
                ln = raw_ln.strip()
                if not ln or SUB_NOISE_RE.match(ln):
                    continue
                lines.append(ln)
        doc.close()

        # Trích phần Mục tiêu đầu ra / Tóm tắt cốt lõi ở đầu giáo án + câu chủ đề của từng phần làm Reference Summary
        full_joined = "\n".join(lines)
        intro_summary = ""
        m_goal = re.search(
            r"(?:Mục tiêu đầu ra[^\n]*|Trọng tâm[^\n]*|Tóm tắt[^\n]*)\n(.{80,520}?)(?=\n(?:Phần\s+1|1\.\s+|I\.\s+))",
            full_joined,
            flags=re.DOTALL | re.IGNORECASE,
        )
        if m_goal:
            intro_summary = re.sub(r"\s+", " ", m_goal.group(1)).strip()

        # Xác định các mục lớn (Chapters) trong thân bài giảng — bỏ qua khối Abstract "Mục tiêu đầu ra" ở đầu trang 1
        # để tránh rò rỉ nguyên văn bản tóm tắt chuẩn (Abstract Leakage) vào câu đầu tiên của bài giảng.
        sections: List[Tuple[str, List[str]]] = []
        cur_title = ""
        cur_body: List[str] = []
        started_main_body = False

        for ln in lines[2:]:
            is_heading = False
            if ln.startswith(("Phần 1:", "Phần 2:", "Phần 3:", "Phần 4:", "Phần 5:", "Phần 6:")):
                is_heading = True
            elif re.match(r"^[1-7]\.\s+[A-ZÀ-Ỹ][^\n]{10,90}$", ln) and not ln.endswith("."):
                if any(kw in ln for kw in ("(P0)", "(P1)", "Kiến trúc", "Thiết kế", "Thuật toán", "Tối ưu", "Cơ chế", "Bảo mật", "Vận hành", "Pipeline", "Chiến lược", "Mô hình")):
                    is_heading = True

            if is_heading:
                if started_main_body:
                    body_txt = " ".join(cur_body).strip()
                    if len(body_txt.split()) >= 40:
                        sections.append((cur_title, cur_body))
                cur_title = ln
                cur_body = []
                started_main_body = True
            elif started_main_body:
                if len(ln) >= 4 and not re.match(r"^[{}\[\]();=_/-]+$", ln):
                    cur_body.append(ln)

        if started_main_body and len(" ".join(cur_body).split()) >= 40:
            sections.append((cur_title, cur_body))

        # Nếu PDF chia theo đề mục `1.1`, `2.1`, `3.1` thì chỉ bắt đầu lấy thân bài từ `1.1` trở đi
        if len(sections) < 3:
            sections = []
            cur_title = ""
            cur_body = []
            started_sub = False
            for ln in lines[2:]:
                if re.match(r"^[1-6]\.1\.?\s+\S+", ln):
                    if started_sub and len(" ".join(cur_body).split()) >= 45:
                        sections.append((cur_title, cur_body))
                    cur_title = ln
                    cur_body = []
                    started_sub = True
                elif started_sub:
                    cur_body.append(ln)
            if started_sub and len(" ".join(cur_body).split()) >= 40:
                sections.append((cur_title, cur_body))

        segments: List[Dict[str, Any]] = []
        gt_boundaries: List[int] = []
        section_headings_summary: List[str] = []
        cur_sec = 0.0

        for s_i, (sec_title, sec_lines) in enumerate(sections[:6]):
            sec_text = " ".join(sec_lines)
            utts = _split_into_spoken_utterances(sec_text, words_per_seg=26)
            if not utts:
                continue
            if s_i > 0 and len(segments) > 0:
                gt_boundaries.append(len(segments))
            section_headings_summary.append(sec_title)
            for u in utts:
                dur = round(max(6.5, len(u.split()) / 2.25), 2)
                segments.append(
                    {
                        "startSec": round(cur_sec, 2),
                        "endSec": round(cur_sec + dur, 2),
                        "text": u,
                    }
                )
                cur_sec += dur + 0.4

        # Reference Summary hoàn toàn độc lập với câu thoại thân bài: gồm khối "Mục tiêu đầu ra" của giảng viên + khung tiêu đề các phần
        ref_summary = (
            f"{intro_summary} Nội dung trọng tâm gồm: {'; '.join(section_headings_summary)}."
            if intro_summary
            else f"Nội dung trọng tâm buổi học gồm: {'; '.join(section_headings_summary)}."
        ).strip()

        records.append(
            {
                "lectureId": f"LEC-{idx:02d}",
                "courseFolder": pdf_path.parent.name,
                "sourcePdf": pdf_path.name,
                "totalSegments": len(segments),
                "durationSec": round(cur_sec, 2),
                "gtChapterCount": len(gt_boundaries) + 1,
                "gtBoundaries": gt_boundaries,
                "referenceSummary": ref_summary,
                "segments": segments,
            }
        )

    DATASET_PATH.write_text(
        "\n".join(json.dumps(r, ensure_ascii=False) for r in records) + "\n",
        encoding="utf-8",
    )
    return records


def _fixed_interval_boundaries(segments: List[Dict[str, Any]], interval_sec: float = 95.0) -> List[int]:
    """Baseline chia chương cố định mỗi `interval_sec` giây (không hiểu ngữ nghĩa chuyển chủ đề)."""
    boundaries: List[int] = []
    next_cut = interval_sec
    for idx, seg in enumerate(segments):
        if idx == 0:
            continue
        st = float(seg.get("startSec", 0.0))
        if st >= next_cut:
            boundaries.append(idx)
            while next_cut <= st:
                next_cut += interval_sec
    return boundaries


def _texttiling_pred_boundaries(segments: List[Dict[str, Any]], chapters: List[Dict[str, Any]]) -> List[int]:
    """Ánh xạ mốc `startSec` của chương do `segment_topics_cosine_shift` trả về sang chỉ mục đoạn thoại."""
    start_to_idx = {round(float(s["startSec"]), 2): i for i, s in enumerate(segments)}
    bounds: List[int] = []
    for ch in chapters[1:]:
        st = round(float(ch["startSec"]), 2)
        if st in start_to_idx and start_to_idx[st] > 0:
            bounds.append(start_to_idx[st])
        else:
            nearest = min(range(len(segments)), key=lambda i: abs(float(segments[i]["startSec"]) - st))
            if nearest > 0:
                bounds.append(nearest)
    return sorted(set(bounds))


def _lead_k_baseline_summary(segments: List[Dict[str, Any]], k: int = 4) -> str:
    """Baseline tóm tắt trích xuất `Lead-K`: lấy `K` câu đầu tiên của bài giảng."""
    sents: List[str] = []
    for seg in segments:
        for s in re.split(r"(?<=[.!?])\s+", str(seg.get("text", "")).strip()):
            if len(s.split()) >= 5:
                sents.append(s.strip())
                if len(sents) >= k:
                    return " ".join(sents)
    return " ".join(sents)


def run_lecture_nlp_eval(force_rebuild_dataset: bool = False) -> Dict[str, Any]:
    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    lectures = build_or_load_lecture_dataset(force_rebuild=force_rebuild_dataset)

    base_pks: List[float] = []
    prop_pks: List[float] = []
    base_wds: List[float] = []
    prop_wds: List[float] = []
    base_bf1s: List[float] = []
    prop_bf1s: List[float] = []

    base_r1s: List[float] = []
    prop_r1s: List[float] = []
    base_r2s: List[float] = []
    prop_r2s: List[float] = []
    base_rls: List[float] = []
    prop_rls: List[float] = []

    per_lecture: List[Dict[str, Any]] = []

    for lec in lectures:
        segs = lec["segments"]
        gt_b = lec["gtBoundaries"]
        n_seg = len(segs)

        # 1. Topic Segmentation: Fixed-95s Baseline vs TextTiling Cosine-Shift
        b_fixed = _fixed_interval_boundaries(segs, interval_sec=95.0)
        chapters = segment_topics_cosine_shift(segs, max_chapters=7)
        b_tt = _texttiling_pred_boundaries(segs, chapters)

        m_fixed = compute_pk_and_windowdiff(n_seg, gt_b, b_fixed)
        m_tt = compute_pk_and_windowdiff(n_seg, gt_b, b_tt)

        base_pks.append(m_fixed["pk"])
        prop_pks.append(m_tt["pk"])
        base_wds.append(m_fixed["windowDiff"])
        prop_wds.append(m_tt["windowDiff"])
        base_bf1s.append(m_fixed["boundaryF1Tol1"])
        prop_bf1s.append(m_tt["boundaryF1Tol1"])

        # 2. Extractive Summarization: Lead-4 vs MMR (lambda=0.72)
        lead_txt = _lead_k_baseline_summary(segs, k=4)
        mmr_out = summarize_extractive_mmr(segs, max_sentences=4, lambda_param=0.72)
        mmr_txt = " ".join(b["text"] for b in mmr_out.get("bullets", []))

        rg_lead = compute_rouge_scores(lead_txt, lec["referenceSummary"])
        rg_mmr = compute_rouge_scores(mmr_txt, lec["referenceSummary"])

        base_r1s.append(rg_lead["rouge1"])
        prop_r1s.append(rg_mmr["rouge1"])
        base_r2s.append(rg_lead["rouge2"])
        prop_r2s.append(rg_mmr["rouge2"])
        base_rls.append(rg_lead["rougeL"])
        prop_rls.append(rg_mmr["rougeL"])

        per_lecture.append(
            {
                "lectureId": lec["lectureId"],
                "sourcePdf": lec["sourcePdf"],
                "totalSegments": n_seg,
                "gtChapters": lec["gtChapterCount"],
                "predChapters": len(chapters),
                "fixedPk": m_fixed["pk"],
                "textTilingPk": m_tt["pk"],
                "leadRougeL": rg_lead["rougeL"],
                "mmrRougeL": rg_mmr["rougeL"],
            }
        )

    seg_summary = {
        "baseline_fixed_window": {
            "pk": bootstrap_mean_ci(base_pks),
            "windowDiff": bootstrap_mean_ci(base_wds),
            "boundaryF1": bootstrap_mean_ci(base_bf1s),
        },
        "proposed_texttiling_cosine": {
            "pk": bootstrap_mean_ci(prop_pks),
            "windowDiff": bootstrap_mean_ci(prop_wds),
            "boundaryF1": bootstrap_mean_ci(prop_bf1s),
        },
        "significance": {
            "pkPValue": paired_permutation_pvalue(base_pks, prop_pks),
            "windowDiffPValue": paired_permutation_pvalue(base_wds, prop_wds),
            "boundaryF1PValue": paired_permutation_pvalue(base_bf1s, prop_bf1s),
        },
    }

    sum_summary = {
        "baseline_lead4": {
            "rouge1": bootstrap_mean_ci(base_r1s),
            "rouge2": bootstrap_mean_ci(base_r2s),
            "rougeL": bootstrap_mean_ci(base_rls),
        },
        "proposed_mmr_extractive": {
            "rouge1": bootstrap_mean_ci(prop_r1s),
            "rouge2": bootstrap_mean_ci(prop_r2s),
            "rougeL": bootstrap_mean_ci(prop_rls),
        },
        "significance": {
            "rouge1PValue": paired_permutation_pvalue(base_r1s, prop_r1s),
            "rouge2PValue": paired_permutation_pvalue(base_r2s, prop_r2s),
            "rougeLPValue": paired_permutation_pvalue(base_rls, prop_rls),
        },
    }

    report = {
        "generatedAtUtc": datetime.now(timezone.utc).isoformat(),
        "dataset": "3T-LectureChapters-24 (Extracted from 24 Official Course Lesson PDFs)",
        "lectureCount": len(lectures),
        "totalUtteranceSegments": sum(item["totalSegments"] for item in per_lecture),
        "topicSegmentation": seg_summary,
        "extractiveSummarization": sum_summary,
        "perLecture": per_lecture,
    }

    out_json = REPORTS_DIR / "lecture_nlp_eval_vi.json"
    out_md = REPORTS_DIR / "lecture_nlp_eval_vi.md"
    out_json.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    out_md.write_text(render_lecture_nlp_markdown(report), encoding="utf-8")
    report["savedPaths"] = {"json": str(out_json), "markdown": str(out_md)}
    return report


def render_lecture_nlp_markdown(report: Dict[str, Any]) -> str:
    seg_b = report["topicSegmentation"]["baseline_fixed_window"]
    seg_p = report["topicSegmentation"]["proposed_texttiling_cosine"]
    seg_sig = report["topicSegmentation"]["significance"]

    sum_b = report["extractiveSummarization"]["baseline_lead4"]
    sum_p = report["extractiveSummarization"]["proposed_mmr_extractive"]
    sum_sig = report["extractiveSummarization"]["significance"]

    lines = [
        "# ĐÁNH GIÁ THỰC NGHIỆM PHÂN ĐOẠN CHƯƠNG (`TEXTTILING`) & TÓM TẮT BÀI GIẢNG (`MMR` — `0` LLM)",
        "",
        f"- **Thời điểm đo (UTC):** `{report['generatedAtUtc']}`",
        f"- **Bộ dữ liệu:** `{report['dataset']}` (`{report['lectureCount']}` bài giảng · `{report['totalUtteranceSegments']}` đoạn thoại).",
        "",
        "## 1. Phân Đoạn Chủ Đề Tự Động (`Fixed-Interval 95s` vs `TextTiling Cosine-Shift`)",
        "",
        "| Thước đo (`95% Bootstrap CI`) | `Baseline` (Fixed-Window 95s) | `Proposed` (`TextTiling Cosine-Shift`) | Kiểm định cặp (`p-value`) |",
        "| :--- | :---: | :---: | :---: |",
        f"| **Pk Error Rate (↓)** | `{format_ci95(seg_b['pk']['mean'], seg_b['pk']['ci95'])}` | **`{format_ci95(seg_p['pk']['mean'], seg_p['pk']['ci95'])}`** | `{format_pvalue(seg_sig['pkPValue'])}` |",
        f"| **WindowDiff (↓)** | `{format_ci95(seg_b['windowDiff']['mean'], seg_b['windowDiff']['ci95'])}` | **`{format_ci95(seg_p['windowDiff']['mean'], seg_p['windowDiff']['ci95'])}`** | `{format_pvalue(seg_sig['windowDiffPValue'])}` |",
        f"| **Boundary F1 (±2 seg, ↑)** | `{format_ci95(seg_b['boundaryF1']['mean'], seg_b['boundaryF1']['ci95'])}` | **`{format_ci95(seg_p['boundaryF1']['mean'], seg_p['boundaryF1']['ci95'])}`** | `{format_pvalue(seg_sig['boundaryF1PValue'])}` |",
        "",
        "## 2. Tóm Tắt Trích Xuất Giảm Trùng Lặp (`Lead-4 Baseline` vs `MMR lambda=0.72`)",
        "",
        "| Thước đo (`95% Bootstrap CI`) | `Baseline` (`Lead-4` Extractive) | `Proposed` (`MMR` Extractive) | Kiểm định cặp (`p-value`) |",
        "| :--- | :---: | :---: | :---: |",
        f"| **ROUGE-1 F1 (↑)** | `{format_ci95(sum_b['rouge1']['mean'], sum_b['rouge1']['ci95'])}` | **`{format_ci95(sum_p['rouge1']['mean'], sum_p['rouge1']['ci95'])}`** | `{format_pvalue(sum_sig['rouge1PValue'])}` |",
        f"| **ROUGE-2 F1 (↑)** | `{format_ci95(sum_b['rouge2']['mean'], sum_b['rouge2']['ci95'])}` | **`{format_ci95(sum_p['rouge2']['mean'], sum_p['rouge2']['ci95'])}`** | `{format_pvalue(sum_sig['rouge2PValue'])}` |",
        f"| **ROUGE-L F1 (↑)** | `{format_ci95(sum_b['rougeL']['mean'], sum_b['rougeL']['ci95'])}` | **`{format_ci95(sum_p['rougeL']['mean'], sum_p['rougeL']['ci95'])}`** | `{format_pvalue(sum_sig['rougeLPValue'])}` |",
        "",
    ]
    return "\n".join(lines)


def main() -> None:
    res = run_lecture_nlp_eval()
    seg_p = res["topicSegmentation"]["proposed_texttiling_cosine"]
    sum_p = res["extractiveSummarization"]["proposed_mmr_extractive"]
    print(
        f"[Lecture NLP] N={res['lectureCount']} | TextTiling Pk={seg_p['pk']['mean']} {seg_p['pk']['ci95']} | "
        f"MMR ROUGE-L={sum_p['rougeL']['mean']} {sum_p['rougeL']['ci95']}"
    )


if __name__ == "__main__":
    main()
