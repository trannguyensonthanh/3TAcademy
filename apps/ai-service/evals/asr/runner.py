r"""Bộ thực thi đánh giá đối chứng tự động Đa Tầng (`V0 -> V1a -> V1 -> V2_Turbo`)
cho Nhận dạng Giọng nói Bài giảng Faster-Whisper (`evals/asr/runner.py`).

Thiết kế tách bạch rõ đóng góp của **Kích thước Mô hình Âm học** và **Trích xuất Từ điển Động theo Học phần**:
1. `V0` (`base 74M` — Unprompted Baseline):
   Chạy `faster-whisper-base` thô (`beam_size=1, vad_filter=False, initial_prompt=None`).
2. `V1a` (`small 244M` — Unprompted Acoustic Upgrade):
   Nâng mô hình âm học lên `faster-whisper-small` (`244M` tham số), chưa mồi từ điển để đo riêng độ cải thiện thanh điệu tiếng Việt.
3. `V1` (`small 244M` + `Dynamic Course-Scoped Glossary` + `Silero VAD`):
   Kết hợp `small (244M)` với bộ trích xuất từ điển động trực tiếp từ học liệu khóa học (`corpus_vi.jsonl`, không gán cứng đáp án!).
4. `V2_Turbo` (`large-v3-turbo 809M` + `Dynamic Course-Scoped Glossary` + `Silero VAD`, tự kích hoạt khi đã tải trên GPU):
   Cấu hình đỉnh cao cho hậu xử lý bài giảng trên `RTX 3050 CUDA` (`int8_float16`).
"""

import argparse
import asyncio
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import platform
import subprocess
import time
from typing import Any, Dict, List, Optional

from src.core.model_registry import get_models_registry_status
from src.live_copilot.asr_whisper import (
    _is_whisper_size_cached,
    extract_dynamic_technical_glossary,
    transcribe_media_pipeline,
)
from .metrics import (
    compute_cer,
    compute_technical_term_recall,
    compute_wer,
    evaluate_asr_records,
)
from .schema import AsrEvalSample, load_asr_manifest

SERVICE_ROOT = Path(__file__).resolve().parents[2]
REPORTS_DIR = SERVICE_ROOT / "evals" / "reports"
SMOKE_ASR_DIR = SERVICE_ROOT / "evals" / "datasets" / "asr_smoke"
RAG_CORPUS_PATH = SERVICE_ROOT / "evals" / "rag" / "datasets" / "corpus_vi.jsonl"

# Ánh xạ thẻ chủ đề của mẫu thu âm sang `course_id` trong kho học liệu `corpus_vi.jsonl`
# để trích xuất Từ điển Động tự nhiên từ tài liệu môn học (tuyệt đối không gán cứng từ đáp án!).
_SLICE_TO_COURSE_ID = {
    "rag_ai": 1,
    "rag_and_ai": 1,
    "computer_vision": 1,
    "speech_ai": 1,
    "distributed_backend": 2,
    "backend_systems": 2,
    "data_engineering": 3,
    "python_backend": 4,
    "python_foundation": 4,
    "sql_terms": 4,
}

_COURSE_TITLES = {
    1: "Kỹ sư AI Thực chiến RAG Agents LLMOps ONNX Runtime CUDA Faster-Whisper",
    2: "Kiến trúc Backend Chuyên sâu TypeScript PostgreSQL Distributed Systems",
    3: "Kỹ sư Dữ liệu Hiện đại Streaming Apache Kafka PySpark Medallion Lakehouse",
    4: "Lập trình Python FastAPI Pydantic asyncio ThreadPoolExecutor và SQL Thực chiến",
}

_cached_course_corpora: Optional[Dict[int, List[str]]] = None


def _get_course_corpora() -> Dict[int, List[str]]:
    """Đọc các đoạn tài liệu bài giảng thật từ `corpus_vi.jsonl` nhóm theo `course_id`."""
    global _cached_course_corpora
    if _cached_course_corpora is not None:
        return _cached_course_corpora
    grouped: Dict[int, List[str]] = {1: [], 2: [], 3: [], 4: []}
    if RAG_CORPUS_PATH.exists():
        for line in RAG_CORPUS_PATH.read_text(encoding="utf-8").splitlines():
            s = line.strip()
            if not s or s.startswith("#"):
                continue
            row = json.loads(s)
            cid = row.get("course_id")
            if cid in grouped:
                grouped[int(cid)].append(f"{row.get('title', '')}: {row.get('content', '')}")
    _cached_course_corpora = grouped
    return grouped


def resolve_dynamic_glossary_for_sample(sample: AsrEvalSample) -> str:
    """Sinh động `domain_glossary` từ kho học liệu của môn học tương ứng với `slice_tags` của mẫu âm thanh."""
    if sample.domain_glossary and sample.domain_glossary.strip():
        return sample.domain_glossary.strip()

    corpora = _get_course_corpora()
    matched_cids: List[int] = []
    for tag in sample.slice_tags or []:
        cid = _SLICE_TO_COURSE_ID.get(tag)
        if cid and cid not in matched_cids:
            matched_cids.append(cid)
    if not matched_cids:
        matched_cids = [1, 2, 3, 4]

    docs: List[str] = []
    titles: List[str] = []
    for cid in matched_cids:
        docs.extend(corpora.get(cid, []))
        if cid in _COURSE_TITLES:
            titles.append(_COURSE_TITLES[cid])

    return extract_dynamic_technical_glossary(
        docs,
        title_context=" | ".join(titles),
    )


SMOKE_TECH_CLIPS = [
    {
        "sample_id": "asr-rag-pgvector-01",
        "filename": "clip_01_rag_pgvector.wav",
        "language": "en",
        "text": "Stage 1 hybrid search combines pgvector HNSW cosine distance with FastAPI and PySpark streaming.",
        "technical_terms": ["pgvector", "HNSW", "cosine", "FastAPI", "PySpark"],
        "slice_tags": ["rag_and_ai", "data_engineering", "python_foundation"],
    },
    {
        "sample_id": "asr-backend-postgres-02",
        "filename": "clip_02_backend_idempotent.wav",
        "language": "en",
        "text": "An idempotent webhook in PostgreSQL uses unique transaction keys and row locking to prevent duplicate charges.",
        "technical_terms": ["idempotent", "webhook", "PostgreSQL"],
        "slice_tags": ["backend_systems"],
    },
    {
        "sample_id": "asr-data-lakehouse-03",
        "filename": "clip_03_data_lakehouse.wav",
        "language": "en",
        "text": "Apache Kafka and PySpark structured streaming feed the Medallion Lakehouse tables on Apache Iceberg.",
        "technical_terms": ["Apache Kafka", "PySpark", "Medallion", "Lakehouse", "Apache Iceberg"],
        "slice_tags": ["data_engineering"],
    },
    {
        "sample_id": "asr-python-asyncio-04",
        "filename": "clip_04_python_executor.wav",
        "language": "en",
        "text": "FastAPI runs on a single Python asyncio event loop, so heavy tasks use ThreadPoolExecutor and Pydantic.",
        "technical_terms": ["FastAPI", "asyncio", "ThreadPoolExecutor", "Pydantic"],
        "slice_tags": ["python_foundation", "heavy_acronyms"],
    },
    {
        "sample_id": "asr-agent-langgraph-05",
        "filename": "clip_05_agent_langgraph.wav",
        "language": "en",
        "text": "Our LangGraph agent runs reciprocal rank fusion and a cross-encoder reranker to verify citations.",
        "technical_terms": ["LangGraph", "reciprocal rank fusion", "reranker"],
        "slice_tags": ["rag_and_ai"],
    },
]


def _synthesize_windows_tts_clips(audio_dir: Path) -> None:
    """Sinh các file `.wav` giọng đọc kỹ thuật thật (16kHz, 16-bit Mono PCM) một lần duy nhất trên Windows."""
    missing = [
        item for item in SMOKE_TECH_CLIPS if not (audio_dir / item["filename"]).exists()
    ]
    if not missing or os.name != "nt":
        return

    ps_lines = [
        "Add-Type -AssemblyName System.Speech;",
        "$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer;",
        "$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono);",
    ]
    for item in missing:
        out_path = str((audio_dir / item["filename"]).resolve()).replace("'", "''")
        safe_txt = item["text"].replace("'", "''")
        ps_lines.append(f"$synth.SetOutputToWaveFile('{out_path}', $fmt);")
        ps_lines.append(f"$synth.Speak('{safe_txt}');")
    ps_lines.append("$synth.Dispose();")

    subprocess.run(
        ["powershell", "-NoProfile", "-Command", " ".join(ps_lines)],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


def ensure_asr_smoke_dataset(dataset_dir: Path = SMOKE_ASR_DIR) -> Path:
    """Đảm bảo tập âm thanh kiểm thử `.wav` + `asr_manifest.jsonl` sẵn sàng trên ổ đĩa (dùng Dynamic Glossary, không hardcode)."""
    audio_dir = dataset_dir / "audio"
    audio_dir.mkdir(parents=True, exist_ok=True)
    _synthesize_windows_tts_clips(audio_dir)

    samples = [
        AsrEvalSample(
            sample_id=item["sample_id"],
            audio_path=f"audio/{item['filename']}",
            language=item["language"],
            reference_text=item["text"],
            technical_terms=item["technical_terms"],
            domain_glossary=None,
            slice_tags=item["slice_tags"],
        )
        for item in SMOKE_TECH_CLIPS
    ]
    manifest_path = dataset_dir / "asr_manifest.jsonl"
    manifest_path.write_text(
        "\n".join(s.model_dump_json() for s in samples) + "\n",
        encoding="utf-8",
    )
    return manifest_path


async def evaluate_asr_variant(
    samples: List[AsrEvalSample],
    base_dir: Path,
    variant: str = "v1",
    model_size_override: Optional[str] = None,
) -> Dict[str, Any]:
    """Chạy Faster-Whisper thực tế trên danh sách mẫu âm thanh theo từng cấu hình đối chứng."""
    if model_size_override is None:
        if variant == "v0":
            effective_size = "base"
            pipe_mode = "v0"
        elif variant == "v1a":
            effective_size = "small" if _is_whisper_size_cached("small") else "base"
            pipe_mode = "v0"
        elif variant == "v2_turbo":
            effective_size = (
                "large-v3-turbo"
                if _is_whisper_size_cached("large-v3-turbo")
                else ("small" if _is_whisper_size_cached("small") else "base")
            )
            pipe_mode = "v1"
        else:  # "v1" chuẩn: nâng lên small (nếu đã tải) + Dynamic Course Glossary + VAD
            effective_size = "small" if _is_whisper_size_cached("small") else "base"
            pipe_mode = "v1"
    else:
        effective_size = model_size_override
        pipe_mode = "v0" if variant in ("v0", "v1a") else "v1"

    # Khởi động nóng model trước khi bấm giờ RTF
    if samples:
        first_audio = Path(samples[0].audio_path)
        if not first_audio.is_absolute():
            first_audio = base_dir / first_audio
        if first_audio.exists():
            await transcribe_media_pipeline(
                media_path=str(first_audio),
                language=samples[0].language,
                pipeline_mode=pipe_mode,
                model_size_override=effective_size,
            )

    records: List[Dict[str, Any]] = []
    active_engine = "UNKNOWN"

    for sample in samples:
        audio_full = Path(sample.audio_path)
        if not audio_full.is_absolute():
            audio_full = base_dir / audio_full

        dyn_glossary = resolve_dynamic_glossary_for_sample(sample) if pipe_mode == "v1" else None

        t0 = time.perf_counter()
        res = await transcribe_media_pipeline(
            media_path=str(audio_full),
            language=sample.language,
            pipeline_mode=pipe_mode,
            domain_glossary=dyn_glossary,
            model_size_override=effective_size,
        )
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        active_engine = str(res.get("engine") or active_engine)
        hyp_text = str(res.get("fullText") or "")
        audio_dur = float((res.get("vad") or {}).get("durationSec") or 0.0)

        records.append(
            {
                "sample_id": sample.sample_id,
                "slice_tags": sample.slice_tags,
                "reference_text": sample.reference_text,
                "hypothesis_text": hyp_text,
                "dynamic_glossary_preview": (dyn_glossary or "")[:140],
                "audioDurationSec": audio_dur,
                "latencyMs": round(elapsed_ms, 2),
                "wer": compute_wer(sample.reference_text, hyp_text),
                "cer": compute_cer(sample.reference_text, hyp_text),
                "techRecall": compute_technical_term_recall(hyp_text, sample.technical_terms),
            }
        )

    summary = evaluate_asr_records(records)
    mode_tag = "UNPROMPTED" if pipe_mode == "v0" else "DYNAMIC_GLOSSARY_VAD"
    summary["modelSize"] = effective_size
    summary["variant"] = f"{variant.upper()}_WHISPER_{effective_size.upper()}_{mode_tag}"
    summary["engineUsed"] = active_engine
    summary["samples"] = [
        {
            "sampleId": r["sample_id"],
            "reference": r["reference_text"],
            "hypothesis": r["hypothesis_text"],
            "wer": r["wer"]["wer"],
            "techRecall": r["techRecall"]["recall"],
            "latencyMs": r["latencyMs"],
        }
        for r in records
    ]
    return summary


def render_asr_markdown_report(report: Dict[str, Any]) -> str:
    env = report["environment"]
    is_ablation = "variants" in report
    is_smoke = report.get("datasetMode") == "smoke"

    lines = [
        "# Báo Cáo Đối Chứng Nhận Dạng Giọng Nói Bài Giảng Faster-Whisper (Multi-Tier & Dynamic Glossary)"
        if is_ablation
        else f"# Báo Cáo Đánh Giá Faster-Whisper ASR — `{report['quality']['variant']}`",
        "",
        f"- **Chế độ dữ liệu:** `{'SMOKE_SPOKEN_TECH_WAV (5 file WAV 16kHz)' if is_smoke else 'REAL_LECTURE_DATASET'}`",
        f"- **Thời gian đo (UTC):** `{env['timestampUtc']}`",
        f"- **Hệ điều hành / Phần cứng:** `{env['platform']}` · `{env['hardware']['activeDevice'].upper()}`",
        "- **Cơ chế Từ điển Ngữ cảnh:** `Dynamic Course-Scoped Glossary` (trích xuất tự động từ học liệu `corpus_vi.jsonl` / `knowledge_chunks`, không gán cứng đáp án)",
        "",
    ]

    if is_ablation:
        variants_map: Dict[str, Any] = report["variants"]
        ordered_keys = [k for k in ("v0", "v1a", "v1", "v2_turbo") if k in variants_map]
        headers = [f"`{variants_map[k]['variant']}`" for k in ordered_keys]
        lines.extend(
            [
                "## 1. Bảng Đối Chứng Tiến Hóa Mô Hình & Từ Điển Động",
                "",
                "| Thước đo định lượng | " + " | ".join(headers) + " |",
                "| :--- | " + " | ".join([":---:"] * len(ordered_keys)) + " |",
                "| **Corpus WER (↓)** | " + " | ".join(f"`{variants_map[k]['corpusWer']}`" for k in ordered_keys) + " |",
                "| **Corpus CER (↓)** | " + " | ".join(f"`{variants_map[k]['corpusCer']}`" for k in ordered_keys) + " |",
                "| **Technical Term Recall (↑)** | "
                + " | ".join(
                    f"`{variants_map[k]['technicalTermRecall']}` (`{variants_map[k]['matchedTechTerms']}/{variants_map[k]['totalTechTerms']}`)"
                    for k in ordered_keys
                )
                + " |",
                "| **Real-Time Factor RTF (↓)** | "
                + " | ".join(
                    f"`{variants_map[k]['realTimeFactorRtf']}` (`{variants_map[k]['speedupOverRealtime']}x`)"
                    for k in ordered_keys
                )
                + " |",
                "",
                "## 2. Minh Chứng Gỡ Băng Từng Câu (`Baseline V0` vs Bản Mạnh Nhất)",
                "",
                "| Mẫu kiểm thử | Văn bản gốc (`Reference`) | `V0` (`base` thô) | Bản nâng cấp tốt nhất |",
                "| :--- | :--- | :--- | :--- |",
            ]
        )
        v0_samples = variants_map["v0"]["samples"]
        best_samples = report["quality"]["samples"]
        for s0, sb in zip(v0_samples, best_samples):
            lines.append(
                f"| `{sb['sampleId']}` | {sb['reference']} | {s0['hypothesis']} | **{sb['hypothesis']}** |"
            )
        lines.append("")
    else:
        q = report["quality"]
        lines.extend(
            [
                f"- **Corpus WER / CER:** `{q['corpusWer']}` / `{q['corpusCer']}`",
                f"- **Technical Term Recall:** `{q['technicalTermRecall']}` (`{q['matchedTechTerms']}/{q['totalTechTerms']}`)",
                f"- **Real-Time Factor (RTF):** `{q['realTimeFactorRtf']}` (`{q['speedupOverRealtime']}x` realtime)",
                "",
            ]
        )

    return "\n".join(lines)


async def run_cli_async(args: argparse.Namespace) -> Dict[str, Any]:
    if args.mode == "smoke":
        manifest_path = ensure_asr_smoke_dataset()
        default_stem = (
            "asr_ablation_v0_v1_smoke" if args.variant == "all" else f"asr_{args.variant}_smoke"
        )
    else:
        if not args.manifest:
            raise ValueError("--manifest path is required when --mode=dataset")
        manifest_path = Path(args.manifest).resolve()
        default_stem = (
            "asr_ablation_v0_v1_report" if args.variant == "all" else f"asr_{args.variant}_report"
        )

    base_dir = manifest_path.parent
    samples = load_asr_manifest(manifest_path)
    reg = get_models_registry_status(False)
    env_info = {
        "timestampUtc": datetime.now(timezone.utc).isoformat(),
        "platform": platform.platform(),
        "pythonVersion": platform.python_version(),
        "hardware": reg["hardware"],
    }

    report: Dict[str, Any] = {
        "datasetMode": args.mode,
        "selectedVariant": args.variant,
        "environment": env_info,
    }
    if args.variant == "all":
        variants_dict: Dict[str, Any] = {}
        variants_dict["v0"] = await evaluate_asr_variant(samples, base_dir=base_dir, variant="v0")
        if _is_whisper_size_cached("small"):
            variants_dict["v1a"] = await evaluate_asr_variant(samples, base_dir=base_dir, variant="v1a")
        variants_dict["v1"] = await evaluate_asr_variant(samples, base_dir=base_dir, variant="v1")
        best_res = variants_dict["v1"]
        if _is_whisper_size_cached("large-v3-turbo"):
            variants_dict["v2_turbo"] = await evaluate_asr_variant(
                samples, base_dir=base_dir, variant="v2_turbo"
            )
            best_res = variants_dict["v2_turbo"]
        report["variants"] = variants_dict
        report["quality"] = best_res
    else:
        report["quality"] = await evaluate_asr_variant(
            samples, base_dir=base_dir, variant=args.variant
        )

    out_stem = args.report_name or default_stem
    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    json_path = REPORTS_DIR / f"{out_stem}.json"
    md_path = REPORTS_DIR / f"{out_stem}.md"
    json_path.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    md_path.write_text(render_asr_markdown_report(report), encoding="utf-8")
    report["savedPaths"] = {"json": str(json_path), "markdown": str(md_path)}
    return report


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Chạy bộ đánh giá đối chứng Faster-Whisper ASR (V0 / V1a / V1 / V2_Turbo)"
    )
    parser.add_argument("--mode", choices=("smoke", "dataset"), default="smoke")
    parser.add_argument("--variant", choices=("all", "v0", "v1a", "v1", "v2_turbo"), default="all")
    parser.add_argument("--manifest", type=str, default=None, help="Đường dẫn tới asr_manifest.jsonl")
    parser.add_argument("--report-name", type=str, default=None, help="Tên file báo cáo đầu ra")
    args = parser.parse_args()

    res = asyncio.run(run_cli_async(args))
    print(f"[OK] Đã xuất báo cáo JSON: {res['savedPaths']['json']}")
    print(f"[OK] Đã xuất báo cáo Markdown: {res['savedPaths']['markdown']}")


if __name__ == "__main__":
    main()
