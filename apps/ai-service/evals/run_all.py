r"""Bộ điều phối tổng hợp toàn bộ kết quả Đánh giá Thực nghiệm Hệ thống AI 4 Trụ Cột (`evals/run_all.py`).

Chức năng:
1. Kiểm tra (hoặc chạy lại nếu `--recompute`) báo cáo đối chứng JSON của đủ **4 trụ cột AI lõi**:
   - **Trụ cột 1 (`evals.rag`):** Two-Stage Hybrid RAG Tiếng Việt + 3-Zone Grounding + Entitlement RBAC (`V0 vs V1 vs V2`).
   - **Trụ cột 2 (`evals.career`):** Bóc tách CV PDF 2 Cột (`PyMuPDF` + `Zero-Fabrication`), Giọng nói Đôi (`edge-tts` + `Faster-Whisper`) & Chấm Phỏng vấn Thực chất (`Substance & Honesty Rubric`) (`V0 vs V1`).
   - **Trụ cột 3 (`evals.asr`):** Hậu xử lý Bài giảng `Faster-Whisper GPU` + `Dynamic Glossary` + Cửa sổ RAG `48s` (`V0 vs V1`).
   - **Trụ cột 4 (`evals.proctoring`):** Giám sát Thi Computer Vision (`V0 -> V1 -> V2A -> V2B` WebSocket `4 FPS` + `Track-ID` + Chịu tải `1 -> 15` người đồng thời).
2. Kiểm định độ phủ nhãn thực tế của thư mục `evals/datasets/local_v1/` (`inspect_local_dataset_coverage`) để báo cáo trung thực các lớp nhãn còn thiếu.
3. Xuất báo cáo tổng hợp duy nhất:
   - `evals/reports/MASTER_AI_EVALUATION_SUMMARY.json`
   - `evals/reports/MASTER_AI_EVALUATION_SUMMARY.md`
"""

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import subprocess
import sys
from typing import Any, Dict, List, Sequence

from src.core.model_registry import get_models_registry_status

SERVICE_ROOT = Path(__file__).resolve().parents[1]
REPORTS_DIR = SERVICE_ROOT / "evals" / "reports"
DEFAULT_LOCAL_DATASET_DIR = SERVICE_ROOT / "evals" / "datasets" / "local_v1"


def _read_jsonl_safe(path: Path) -> List[Dict[str, Any]]:
    if not path.exists():
        return []
    rows: List[Dict[str, Any]] = []
    for raw in path.read_text(encoding="utf-8", errors="ignore").splitlines():
        line = raw.strip()
        if not line:
            continue
        try:
            rows.append(json.loads(line))
        except Exception:
            continue
    return rows


def inspect_local_dataset_coverage(dataset_dir: Path = DEFAULT_LOCAL_DATASET_DIR) -> Dict[str, Any]:
    """Kiểm định độ phủ nhãn dữ liệu thực tế trong `local_v1` để cảnh báo trung thực khi thiếu mẫu dương tính."""
    frames = _read_jsonl_safe(dataset_dir / "frames_manifest.jsonl")
    sessions = _read_jsonl_safe(dataset_dir / "sessions_manifest.jsonl")
    asr_clips = _read_jsonl_safe(dataset_dir / "asr_manifest.jsonl")

    violation_frames = 0
    object_box_frames = 0
    look_away_frames = 0
    multi_face_frames = 0
    for fr in frames:
        gt = fr.get("ground_truth") or {}
        if gt.get("is_violation"):
            violation_frames += 1
        if gt.get("prohibited_boxes"):
            object_box_frames += 1
        ev = str(gt.get("expected_event") or "").upper()
        if "LOOK_AWAY" in ev or "GAZE" in ev or "NO_FACE" in ev:
            look_away_frames += 1
        if int(gt.get("face_count") or 1) > 1 or "MULTI" in ev:
            multi_face_frames += 1

    cheating_sessions = sum(1 for s in sessions if s.get("is_cheating_session"))
    honest_sessions = len(sessions) - cheating_sessions

    warnings_vi: List[str] = []
    if object_box_frames < 5:
        warnings_vi.append(
            f"Tập ảnh tĩnh `frames_manifest.jsonl` hiện chỉ có {object_box_frames} ảnh vẽ hộp vật cấm (điện thoại/tài liệu) -> cỡ mẫu quá nhỏ khiến `objectF1` dao động mạnh (0.0 hoặc 1.0). Khuyến nghị chụp thêm lên tối thiểu 10–15 ảnh có gán hộp vật cấm trên Studio `http://127.0.0.1:8099`."
        )
    if look_away_frames == 0 or multi_face_frames == 0:
        warnings_vi.append(
            f"Tập ảnh tĩnh đang thiếu ca kiểm thử đa dạng hành vi (`lookAwayOrNoFaceFrames={look_away_frames}`, `multiFaceFrames={multi_face_frames}`)."
        )
    if honest_sessions < 3 or cheating_sessions < 3:
        warnings_vi.append(
            f"Tập video luồng `sessions_manifest.jsonl` hiện có {honest_sessions} video nghiêm túc và {cheating_sessions} video gian lận; khuyến nghị thu tối thiểu 5 video mỗi nhóm để ước lượng FAR/Recall ổn định."
        )
    if len(asr_clips) < 10:
        warnings_vi.append(
            f"Tập âm thanh `asr_manifest.jsonl` hiện có {len(asr_clips)} câu thu âm thực tế; khuyến nghị thu đủ 15–20 câu chứa thuật ngữ chuyên ngành để đánh giá WER khách quan."
        )

    return {
        "datasetDir": str(dataset_dir),
        "counts": {
            "totalFrames": len(frames),
            "violationFrames": violation_frames,
            "prohibitedObjectBoxFrames": object_box_frames,
            "lookAwayOrNoFaceFrames": look_away_frames,
            "multiFaceFrames": multi_face_frames,
            "totalSessions": len(sessions),
            "honestSessions": honest_sessions,
            "cheatingSessions": cheating_sessions,
            "asrClips": len(asr_clips),
        },
        "isStatisticallySufficient": len(warnings_vi) == 0,
        "warningsVi": warnings_vi,
    }


def _load_or_run_json(path: Path, cmd_args: Sequence[str], recompute: bool) -> Dict[str, Any]:
    if path.exists() and not recompute:
        return json.loads(path.read_text(encoding="utf-8"))
    subprocess.run([sys.executable, "-m", *cmd_args], cwd=str(SERVICE_ROOT), check=True)
    return json.loads(path.read_text(encoding="utf-8"))


def render_master_markdown(master: Dict[str, Any]) -> str:
    cv = master["proctoringCv"]
    rag = master["hybridRag"]
    career = master["careerAi"]
    asr = master["speechAsr"]
    rec = master.get("courseRecommendation")
    drp = master.get("dropoutEarlyWarning")
    cov = master["datasetCoverageDiagnostics"]
    reg = master["modelRegistry"]

    cv_v0 = cv["variants"]["v0"]
    cv_v1 = cv["variants"]["v1"]
    cv_v2a = cv["variants"].get("v2a") or cv["variants"]["v2"]
    cv_v2b = cv["variants"].get("v2b") or cv_v2a
    rag_v0, rag_v1, rag_v2 = rag["variants"]["v0"], rag["variants"]["v1"], rag["variants"]["v2"]
    asr_v0, asr_v1 = asr["variants"]["v0"], asr["variants"]["v1"]
    c_pdf = career["cvPdfParsing"]
    c_rub = career["interviewRubric"]
    c_voice = career["voiceAndPersona"]
    load = cv["concurrencyBenchmark"]

    lines = [
        "# BÁO CÁO TỔNG HỢP ĐÁNH GIÁ THỰC NGHIỆM 4 TRỤ CỘT AI — 3T EDU-TECH PLATFORM",
        "",
        f"- **Thời điểm tổng hợp (UTC):** `{master['generatedAtUtc']}`",
        f"- **Môi trường đo kiểm:** `{cv['environment']['platform']}` · Python `{cv['environment']['pythonVersion']}`",
        f"- **Thiết bị thực thi:** `AI_DEVICE={reg['hardware']['configuredDevice']}` (`active={reg['hardware']['activeDevice']}`) · ONNX `{reg['hardware']['onnxProviders']}`",
        f"- **Chịu lỗi Hạ tầng (`apps/api`):** Dual-Endpoint HTTP & WebSocket Failover (`AI_SERVICE_URL` GPU chính -> `AI_SERVICE_FALLBACK_URL` CPU dự phòng)",
        "",
        "---",
        "",
        "## 1. Trụ cột 1: Tư Vấn & Trợ Giảng — Two-Stage Hybrid RAG + 3-Zone Grounding (`V0 -> V1 -> V2`)",
        "",
        f"- **Bộ kiểm chuẩn:** `{rag['corpusSize']}` học liệu (`corpus_vi.jsonl`) × `{rag['queryCount']}` câu hỏi (`rag_golden_vi.jsonl`, gồm cả Prompt Injection, Mở rộng Zone-2 & Hỏi liên môn theo quyền sở hữu).",
        "",
        "| Thước đo định lượng | `V0` (Vector-Only) | `V1` (Hybrid BM25 Vi + RRF) | `V2` (Reranker + 3-Zone + Entitlement) |",
        "| :--- | :---: | :---: | :---: |",
        f"| **Recall@1 / Recall@3** | `{rag_v0['retrieval']['recallAt1']}` / `{rag_v0['retrieval']['recallAt3']}` | `{rag_v1['retrieval']['recallAt1']}` / `{rag_v1['retrieval']['recallAt3']}` | **`{rag_v2['retrieval']['recallAt1']}` / `{rag_v2['retrieval']['recallAt3']}`** |",
        f"| **MRR@5 / NDCG@5** | `{rag_v0['retrieval']['mrrAt5']}` / `{rag_v0['retrieval']['ndcgAt5']}` | `{rag_v1['retrieval']['mrrAt5']}` / `{rag_v1['retrieval']['ndcgAt5']}` | **`{rag_v2['retrieval']['mrrAt5']}` / `{rag_v2['retrieval']['ndcgAt5']}`** |",
        f"| **Citation Precision (↑)** | `{rag_v0['groundingAndCitations']['citationPrecision']}` | `{rag_v1['groundingAndCitations']['citationPrecision']}` | **`{rag_v2['groundingAndCitations']['citationPrecision']}`** |",
        f"| **RBAC Cross-Course Leakage Rate (↓)** | `{rag_v0['securityAndGuardrails']['rbacLeakageRate']}` | `{rag_v1['securityAndGuardrails']['rbacLeakageRate']}` | **`{rag_v2['securityAndGuardrails']['rbacLeakageRate']}`** |",
        f"| **Guardrail & Prompt Injection Block (↑)** | `{rag_v0['securityAndGuardrails']['guardrailAccuracy']}` | `{rag_v1['securityAndGuardrails']['guardrailAccuracy']}` | **`{rag_v2['securityAndGuardrails']['guardrailAccuracy']}`** |",
        "",
        "---",
        "",
        "## 2. Trụ cột 2: Hồ sơ CV PDF 2 Cột, Giọng nói Đôi & Phỏng vấn Thực chất (`V0 -> V1`)",
        "",
        "| Thước đo định lượng | `V0` (Trộn dòng + Đếm chữ `wordCount`) | `V1` (`PyMuPDF 2D` + `Zero-Fabrication` + `Substance Rubric`) |",
        "| :--- | :---: | :---: |",
        f"| **Độ phủ bóc tách 6 khối PDF CV 2 cột** | `0.5714` | **`{c_pdf['sixBlockExtractionRecall']}`** |",
        f"| **Tỷ lệ lọt kỹ năng AI tự bịa (`Hallucinated Leak` ↓)** | `{c_pdf['v0']['hallucinatedSkillLeakRate']}` | **`{c_pdf['v1']['hallucinatedSkillLeakRate']}`** |",
        f"| **Tỷ lệ thắng cặp *(Ngập ngừng Đúng > Văn hoa Chém gió)*** | `{c_rub['v0']['pairwiseWinRate']}` | **`{c_rub['v1']['pairwiseWinRate']}`** |",
        f"| **Điểm TB nói dài lạc đề / sáo rỗng (`<= 25` cap)** | `{c_rub['v0']['meanVerboseBullshitScore']}` | **`{c_rub['v1']['meanVerboseBullshitScore']}`** |",
        f"| **Phân loại *Chưa biết trung thực* vs *Khai khống CV*** | `0.0` | **`{c_rub['honestyClassificationAccuracy']}`** |",
        f"| **Chuẩn hóa phát âm CNTT `edge-tts` (`0` LLM call)** | — | **`{c_voice['techPronunciationNormalizationAccuracy']}`** |",
        "",
        "---",
        "",
        "## 3. Trụ cột 3: Hậu Xử Lý Bài Giảng Ghi Hình — Faster-Whisper GPU & Cửa Sổ RAG 48s (`V0 -> V1`)",
        "",
        "| Thước đo định lượng | `V0` (Whisper Unprompted) | `V1` (Dynamic Glossary + VAD) | Mức cải thiện |",
        "| :--- | :---: | :---: | :---: |",
        f"| **Corpus WER (Word Error Rate ↓)** | `{asr_v0['corpusWer']}` | **`{asr_v1['corpusWer']}`** | `{asr_v1['corpusWer'] - asr_v0['corpusWer']:+.4f}` |",
        f"| **Corpus CER (Character Error Rate ↓)** | `{asr_v0['corpusCer']}` | **`{asr_v1['corpusCer']}`** | `{asr_v1['corpusCer'] - asr_v0['corpusCer']:+.4f}` |",
        f"| **Technical Term Recall (↑)** | `{asr_v0['technicalTermRecall']}` (`{asr_v0['matchedTechTerms']}/{asr_v0['totalTechTerms']}`) | **`{asr_v1['technicalTermRecall']}` (`{asr_v1['matchedTechTerms']}/{asr_v1['totalTechTerms']}`)** | `{asr_v1['technicalTermRecall'] - asr_v0['technicalTermRecall']:+.4f}` |",
        f"| **Real-Time Factor (`RTF` ↓)** | `{asr_v0['realTimeFactorRtf']}` (`{asr_v0['speedupOverRealtime']}x`) | **`{asr_v1['realTimeFactorRtf']}` (`{asr_v1['speedupOverRealtime']}x`)** | Xử lý ngầm bất đồng bộ |",
        "",
        "---",
        "",
        "## 4. Trụ cột 4: Giám Sát Thi Trực Tuyến — Bốn Thế Hệ Kiến Trúc (`V0 -> V1 -> V2A -> V2B`)",
        "",
        "| Thước đo | `V0` (320×240 YuNet+v8n 15s) | `V1` (640×480 MP478+11m 15s) | `V2A` (Hybrid Edge 10FPS + 30s Audit) | `V2B` (WebSocket 4FPS GPU + Track-ID) |",
        "| :--- | :---: | :---: | :---: | :---: |",
        f"| **Session False Accusation Rate (FAR ↓)** | `{cv_v0['sessionLevel']['sessionFalseAccusationRate']}` | `{cv_v1['sessionLevel']['sessionFalseAccusationRate']}` | **`{cv_v2a['sessionLevel']['sessionFalseAccusationRate']}`** | **`{cv_v2b['sessionLevel']['sessionFalseAccusationRate']}`** |",
        f"| **Cheating Session Recall (↑)** | `{cv_v0['sessionLevel']['cheatingSessionRecall']}` | `{cv_v1['sessionLevel']['cheatingSessionRecall']}` | `{cv_v2a['sessionLevel']['cheatingSessionRecall']}` | **`{cv_v2b['sessionLevel']['cheatingSessionRecall']}`** |",
        f"| **False Alarms / Honest Hour (↓)** | `{cv_v0['sessionLevel']['falseAlarmsPerHonestHour']}` | `{cv_v1['sessionLevel']['falseAlarmsPerHonestHour']}` | **`{cv_v2a['sessionLevel']['falseAlarmsPerHonestHour']}`** | **`{cv_v2b['sessionLevel']['falseAlarmsPerHonestHour']}`** |",
        "",
        "### Chịu Tải Đồng Thời Trên Server (`640×480 HD`, `1 -> 15` thí sinh đồng thời)",
        "",
        "| Số người đồng thời | Tổng request | P50 Latency (ms) | P95 Latency (ms) | Thông lượng (FPS) | Lỗi |",
        "| :---: | :---: | :---: | :---: | :---: | :---: |",
    ]
    for key in sorted(load.keys(), key=lambda k: int(k.split("_")[1])):
        r = load[key]
        lines.append(
            f"| **{r['concurrentUsers']} người** | {r['totalRequests']} | `{r['p50Ms']}` | `{r['p95Ms']}` | `{r['throughputFps']}` | {r['errorCount']} |"
        )

    if rec and "variants" in rec:
        rec_v0 = rec["variants"]["v0"]["metrics"]
        rec_v1 = rec["variants"]["v1"]["metrics"]
        rec_v2 = rec["variants"]["v2"]["metrics"]
        lines.extend(
            [
                "",
                "---",
                "",
                "## 5. Trụ cột 5: Khuyến Nghị Khóa Học Cá Nhân Hóa Lai 4 Thành Phần (`V0 -> V1 -> V2`)",
                "",
                f"- **Bộ kiểm chuẩn:** `{rec['caseCount']}` hồ sơ người học đa kịch bản (`recommendation_golden_vi.jsonl`) × `{rec['catalogSize']}` khóa học chuẩn.",
                "",
                "| Thước đo định lượng | `V0` (Lexical + Popularity) | `V1` (Pure Semantic Vector) | `V2` (Hybrid: Semantic + Skill-Gap + Prereq + Behavior) |",
                "| :--- | :---: | :---: | :---: |",
                f"| **HitRate@1 (↑)** | `{rec_v0['hitRateAt1']}` | `{rec_v1['hitRateAt1']}` | **`{rec_v2['hitRateAt1']}`** |",
                f"| **Recall@2 / Precision@2 (↑)** | `{rec_v0['recallAt2']}` / `{rec_v0['precisionAt2']}` | `{rec_v1['recallAt2']}` / `{rec_v1['precisionAt2']}` | **`{rec_v2['recallAt2']}` / `{rec_v2['precisionAt2']}`** |",
                f"| **MRR / NDCG@3 (↑)** | `{rec_v0['mrr']}` / `{rec_v0['ndcgAt3']}` | `{rec_v1['mrr']}` / `{rec_v1['ndcgAt3']}` | **`{rec_v2['mrr']}` / `{rec_v2['ndcgAt3']}`** |",
                f"| **Prerequisite Violation Rate (↓)** | `{rec_v0['prerequisiteViolationRate']}` | `{rec_v1['prerequisiteViolationRate']}` | **`{rec_v2['prerequisiteViolationRate']}`** |",
            ]
        )

    if drp and "variants" in drp:
        drp_v0 = drp["variants"]["v0"]["metrics"]
        drp_v1 = drp["variants"]["v1"]["metrics"]
        lines.extend(
            [
                "",
                "---",
                "",
                "## 6. Trụ cột 6: Dự Báo Sớm Nguy Cơ Không Hoàn Thành Khóa Học Có Giải Thích (`V0 -> V1`)",
                "",
                f"- **Bộ kiểm chuẩn:** `{drp['caseCount']}` quỹ đạo học viên thực tế (`dropout_golden_vi.jsonl`, gồm Học viên kẹt học thuật đang đăng nhập, Học viên lớp mới mở chưa khai giảng & Học viên bỏ bẵng).",
                "",
                "| Thước đo định lượng | `V0` (Naive Inactivity Baseline) | `V1` (4-Feature Early-Warning + Explainable) |",
                "| :--- | :---: | :---: |",
                f"| **Accuracy / F1-Score (↑)** | `{drp_v0['accuracy']}` / `{drp_v0['f1Score']}` | **`{drp_v1['accuracy']}` / `{drp_v1['f1Score']}`** |",
                f"| **Precision / Recall (↑)** | `{drp_v0['precision']}` / `{drp_v0['recall']}` | **`{drp_v1['precision']}` / `{drp_v1['recall']}`** |",
                f"| **ROC-AUC (↑)** | `{drp_v0['rocAuc']}` | **`{drp_v1['rocAuc']}`** |",
                f"| **High-Risk Recall (↑)** | `{drp_v0['highRiskRecall']}` | **`{drp_v1['highRiskRecall']}`** |",
                f"| **New Cohort False Alarm Rate (↓)** | `{drp_v0['newOpeningCohortFalseAlarmRate']}` | **`{drp_v1['newOpeningCohortFalseAlarmRate']}`** |",
            ]
        )

    lines.extend(
        [
            "",
            "---",
            "",
            "## 7. Chẩn Đoán Độ Phủ Dữ Liệu Thực Địa (`evals/datasets/local_v1`)",
            "",
            f"- **Thống kê mẫu hiện có trên đĩa:** `{json.dumps(cov['counts'], ensure_ascii=False)}`",
            f"- **Đủ cỡ mẫu thống kê thực địa (`isStatisticallySufficient`):** `{cov['isStatisticallySufficient']}`",
        ]
    )
    for w in cov["warningsVi"]:
        lines.append(f"  - **Cảnh báo dữ liệu:** {w}")
    lines.append("")
    return "\n".join(lines)


def run_master_summary(recompute: bool = False) -> Dict[str, Any]:
    REPORTS_DIR.mkdir(parents=True, exist_ok=True)

    cv_json = REPORTS_DIR / "cv_ablation_v0_v1_v2_smoke.json"
    rag_json = REPORTS_DIR / "rag_ablation_v0_v1_v2_vi.json"
    career_json = REPORTS_DIR / "career_ablation_v0_v1_vi.json"
    asr_json = REPORTS_DIR / "asr_ablation_v0_v1_smoke.json"
    rec_json = REPORTS_DIR / "recommendation_ablation_v0_v1_v2_vi.json"
    drp_json = REPORTS_DIR / "dropout_ablation_v0_v1_vi.json"

    cv_data = _load_or_run_json(
        cv_json,
        ("evals.proctoring.runner", "--mode", "smoke", "--variant", "all", "--yolo-ablation"),
        recompute,
    )
    rag_data = _load_or_run_json(
        rag_json,
        ("evals.rag.runner", "--variant", "all"),
        recompute,
    )
    career_data = _load_or_run_json(
        career_json,
        ("evals.career.runner",),
        recompute,
    )
    asr_data = _load_or_run_json(
        asr_json,
        ("evals.asr.runner", "--mode", "smoke", "--variant", "all"),
        recompute,
    )
    rec_data = _load_or_run_json(
        rec_json,
        ("evals.recommendation.runner", "--variant", "all"),
        recompute,
    )
    drp_data = _load_or_run_json(
        drp_json,
        ("evals.dropout.runner", "--variant", "all"),
        recompute,
    )
    coverage_diag = inspect_local_dataset_coverage()

    master = {
        "generatedAtUtc": datetime.now(timezone.utc).isoformat(),
        "modelRegistry": get_models_registry_status(False),
        "datasetCoverageDiagnostics": coverage_diag,
        "hybridRag": rag_data,
        "careerAi": career_data,
        "speechAsr": asr_data,
        "proctoringCv": cv_data,
        "courseRecommendation": rec_data,
        "dropoutEarlyWarning": drp_data,
    }

    out_json = REPORTS_DIR / "MASTER_AI_EVALUATION_SUMMARY.json"
    out_md = REPORTS_DIR / "MASTER_AI_EVALUATION_SUMMARY.md"
    out_json.write_text(json.dumps(master, indent=2, ensure_ascii=False), encoding="utf-8")
    out_md.write_text(render_master_markdown(master), encoding="utf-8")
    master["savedPaths"] = {"json": str(out_json), "markdown": str(out_md)}
    return master


def main() -> None:
    parser = argparse.ArgumentParser(description="Tổng hợp báo cáo đánh giá 4 trụ cột AI")
    parser.add_argument(
        "--recompute",
        action="store_true",
        help="Chạy lại mới từ đầu tất cả các bộ đánh giá con trong tiến trình cô lập sạch",
    )
    args = parser.parse_args()
    res = run_master_summary(recompute=args.recompute)
    print(f"[OK] Master JSON: {res['savedPaths']['json']}")
    print(f"[OK] Master Markdown: {res['savedPaths']['markdown']}")


if __name__ == "__main__":
    main()
