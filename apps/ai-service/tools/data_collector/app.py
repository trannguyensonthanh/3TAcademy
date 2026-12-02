r"""Máy chủ Thu Mẫu & Gán Nhãn Cục Bộ Độc Lập (`tools/data_collector/app.py` — Port `8099`).

Nguyên tắc thiết kế bất di bất dịch:
1. KHÔNG nạp bất kỳ mô hình AI nào trong lúc thu mẫu (`0%` tải GPU, `0%` can thiệp vào dữ liệu gốc).
2. Mọi ảnh `.jpg`, video `.webm` (Hình `640x480` + Âm thanh thô `16kHz`), và ghi âm `.wav` (`16kHz Mono PCM`)
   được lưu nguyên bản vào `apps/ai-service/evals/datasets/local_v1/` kèm các file manifest chuẩn `.jsonl`:
   - `frames_manifest.jsonl` (`FrameEvalSample`)
   - `sessions_manifest.jsonl` (`SessionEvalSample` trỏ trực tiếp `video_path`)
   - `asr_manifest.jsonl` (`AsrEvalSample` trỏ trực tiếp `audio_path`)
3. Tích hợp API `/api/run-eval` chạy kiểm chứng 1 chạm (trong tiến trình con cô lập) để bạn vừa quay thử
   vài mẫu của bản thân là kiểm tra được ngay toàn bộ đường ống `Thu mẫu -> Đánh giá V0/V1/V2A/V2B + Whisper`.

Cách khởi chạy từ thư mục `apps/ai-service`:
    .\.venv\Scripts\python.exe -m tools.data_collector.app --port 8099
"""

import argparse
import base64
from datetime import datetime, timezone
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from typing import Any, Dict, List, Optional
import wave

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, HTMLResponse
from pydantic import BaseModel, Field
import uvicorn

from .presets import ASR_SENTENCES_VI_20, FRAME_PRESETS, SESSION_SCRIPTS

TOOL_DIR = Path(__file__).resolve().parent
STATIC_DIR = TOOL_DIR / "static"
SERVICE_ROOT = TOOL_DIR.parents[1]
DEFAULT_DATASET_DIR = SERVICE_ROOT / "evals" / "datasets" / "local_v1"

DEFAULT_EDUTECH_GLOSSARY = (
    "Bài giảng công nghệ thông tin 3T Academy: "
    "pgvector, HNSW, IVFFlat, cosine distance, Reciprocal Rank Fusion, RRF, Cross-Encoder, Reranker, "
    "LangGraph, CRAG, FastAPI, Pydantic, Pytest, Python asyncio, Event Loop, ThreadPoolExecutor, "
    "PostgreSQL, SQLSTATE 40P01, SQLSTATE 23505, SELECT FOR UPDATE, Idempotent Webhook, "
    "Transactional Outbox, Circuit Breaker, Apache Kafka, PySpark, Structured Streaming, "
    "Broadcast Hash Join, Watermarking, Medallion Lakehouse, Apache Iceberg, Window Functions, DENSE_RANK, "
    "ONNX Runtime, CUDA, Faster-Whisper, Backend."
)


def _sanitize_id(raw: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9_-]+", "_", (raw or "").strip()).strip("_")
    if not cleaned:
        raise ValueError("Identifier cannot be empty")
    return cleaned[:80]


def _decode_data_uri_bytes(data_uri_or_b64: str) -> bytes:
    raw = (data_uri_or_b64 or "").strip()
    if "," in raw and raw.lower().startswith("data:"):
        raw = raw.split(",", 1)[1]
    return base64.b64decode(raw, validate=False)


def _read_jsonl(path: Path) -> List[Dict[str, Any]]:
    if not path.exists():
        return []
    rows: List[Dict[str, Any]] = []
    for line in path.read_text(encoding="utf-8").splitlines():
        s = line.strip()
        if s and not s.startswith("#"):
            rows.append(json.loads(s))
    return rows


def _upsert_jsonl_by_key(path: Path, key_field: str, new_record: Dict[str, Any]) -> int:
    rows = _read_jsonl(path)
    target_val = new_record[key_field]
    replaced = False
    out: List[Dict[str, Any]] = []
    for r in rows:
        if r.get(key_field) == target_val:
            out.append(new_record)
            replaced = True
        else:
            out.append(r)
    if not replaced:
        out.append(new_record)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        "\n".join(json.dumps(item, ensure_ascii=False) for item in out) + ("\n" if out else ""),
        encoding="utf-8",
    )
    return len(out)


def _delete_jsonl_by_key(path: Path, key_field: str, key_value: str) -> bool:
    rows = _read_jsonl(path)
    filtered = [r for r in rows if r.get(key_field) != key_value]
    if len(filtered) == len(rows):
        return False
    path.write_text(
        "\n".join(json.dumps(item, ensure_ascii=False) for item in filtered)
        + ("\n" if filtered else ""),
        encoding="utf-8",
    )
    return True


def _ensure_16khz_mono_pcm_wav(raw_audio_bytes: bytes, dest_wav: Path) -> float:
    """Đảm bảo file âm thanh lưu xuống đĩa luôn đạt chuẩn `16,000 Hz, 16-bit Signed Mono PCM WAV` và trả về độ dài (giây)."""
    dest_wav.parent.mkdir(parents=True, exist_ok=True)

    # Nhánh 1: Trình duyệt đã đóng gói sẵn RIFF PCM WAV 16kHz Mono -> kiểm tra header và ghi thẳng siêu tốc
    if raw_audio_bytes[:4] == b"RIFF" and raw_audio_bytes[8:12] == b"WAVE":
        try:
            with wave.open(io.BytesIO(raw_audio_bytes), "rb") as wf:
                if wf.getnchannels() == 1 and wf.getsampwidth() == 2 and wf.getframerate() == 16000:
                    n_frames = wf.getnframes()
                    dest_wav.write_bytes(raw_audio_bytes)
                    return round(n_frames / 16000.0, 2)
        except Exception:
            pass

    # Nhánh 2: Chuyển đổi mọi định dạng âm thanh bất kỳ (WebM/Opus, WAV 48kHz stereo...) về đúng 16kHz Mono PCM bằng PyAV
    import av
    import numpy as np

    pcm_chunks: List[bytes] = []
    total_samples = 0
    with av.open(io.BytesIO(raw_audio_bytes)) as container:
        a_streams = [s for s in container.streams if s.type == "audio"]
        if not a_streams:
            raise ValueError("Uploaded media contains no audio track")
        resampler = av.AudioResampler(format="s16", layout="mono", rate=16000)
        for frame in container.decode(a_streams[0]):
            for out_frame in resampler.resample(frame):
                arr = out_frame.to_ndarray()
                pcm_i16 = np.asarray(arr, dtype=np.int16).reshape(-1)
                total_samples += int(pcm_i16.size)
                pcm_chunks.append(pcm_i16.tobytes())
        for out_frame in resampler.resample(None):
            arr = out_frame.to_ndarray()
            pcm_i16 = np.asarray(arr, dtype=np.int16).reshape(-1)
            total_samples += int(pcm_i16.size)
            pcm_chunks.append(pcm_i16.tobytes())

    with wave.open(str(dest_wav), "wb") as wf_out:
        wf_out.setnchannels(1)
        wf_out.setsampwidth(2)
        wf_out.setframerate(16000)
        wf_out.writeframes(b"".join(pcm_chunks))

    return round(total_samples / 16000.0, 2)


class ParticipantEnrollRequest(BaseModel):
    participant_id: str = Field(..., min_length=1, max_length=40)
    gender: str = Field(default="male")
    wears_glasses: bool = Field(default=False)
    lighting_note: str = Field(default="")
    image_base64: str = Field(..., min_length=32)


class BBoxItemInput(BaseModel):
    label: str
    event_type: str
    bbox: List[int] = Field(..., min_length=4, max_length=4)


class SaveFrameSampleRequest(BaseModel):
    sample_id: str = Field(..., min_length=1, max_length=80)
    participant_id: str = Field(default="P01")
    image_base64: str = Field(..., min_length=32)
    face_count: int = Field(default=1, ge=0, le=10)
    expected_event: str = Field(default="CAMERA_NORMAL")
    is_violation: bool = Field(default=False)
    slice_tags: List[str] = Field(default_factory=list)
    prohibited_boxes: List[BBoxItemInput] = Field(default_factory=list)


class RunLocalEvalRequest(BaseModel):
    target: str = Field(default="all")  # "proctoring" | "asr" | "all"


def create_collector_app(dataset_dir: Optional[Path] = None) -> FastAPI:
    """Khởi tạo ứng dụng FastAPI cho Local Raw Data Studio gắn với thư mục `dataset_dir`."""
    root_dir = (dataset_dir or Path(os.environ.get("COLLECTOR_DATASET_DIR", str(DEFAULT_DATASET_DIR)))).resolve()
    app = FastAPI(title="3T Local Raw Data Collection Studio", version="1.0.0")
    app.state.dataset_dir = root_dir

    def _paths() -> Dict[str, Path]:
        d: Path = app.state.dataset_dir
        for sub in ("participants", "frames", "sessions", "asr"):
            (d / sub).mkdir(parents=True, exist_ok=True)
        return {
            "root": d,
            "participants": d / "participants",
            "frames": d / "frames",
            "sessions": d / "sessions",
            "asr": d / "asr",
            "frames_manifest": d / "frames_manifest.jsonl",
            "sessions_manifest": d / "sessions_manifest.jsonl",
            "asr_manifest": d / "asr_manifest.jsonl",
        }

    @app.get("/", response_class=HTMLResponse)
    @app.get("/studio", response_class=HTMLResponse)
    async def serve_studio_ui():
        index_file = STATIC_DIR / "index.html"
        return HTMLResponse(index_file.read_text(encoding="utf-8"))

    @app.get("/api/presets")
    async def get_presets():
        return {
            "framePresets": FRAME_PRESETS,
            "sessionScripts": SESSION_SCRIPTS,
            "asrSentences": ASR_SENTENCES_VI_20,
        }

    @app.get("/api/summary")
    async def get_dataset_summary():
        p = _paths()
        participants: List[Dict[str, Any]] = []
        for meta_file in sorted(p["participants"].glob("*/meta.json")):
            try:
                participants.append(json.loads(meta_file.read_text(encoding="utf-8")))
            except Exception:
                pass
        frames = _read_jsonl(p["frames_manifest"])
        sessions = _read_jsonl(p["sessions_manifest"])
        asr_clips = _read_jsonl(p["asr_manifest"])
        from evals.run_all import inspect_local_dataset_coverage

        return {
            "datasetDir": str(p["root"]),
            "counts": {
                "participants": len(participants),
                "frames": len(frames),
                "sessions": len(sessions),
                "asr": len(asr_clips),
            },
            "datasetDiagnostics": inspect_local_dataset_coverage(p["root"]),
            "participants": participants,
            "frames": list(reversed(frames[-30:])),
            "sessions": list(reversed(sessions[-20:])),
            "asr": asr_clips,
        }

    @app.get("/api/media/{folder}/{filename}")
    async def serve_captured_media(folder: str, filename: str):
        if folder not in ("frames", "sessions", "asr", "participants"):
            raise HTTPException(status_code=400, detail="Invalid media folder")
        safe_name = Path(filename).name
        p = _paths()
        target = p[folder] / safe_name
        if not target.exists():
            raise HTTPException(status_code=404, detail="Media file not found")
        return FileResponse(target)

    @app.post("/api/participants")
    async def enroll_participant(req: ParticipantEnrollRequest):
        pid = _sanitize_id(req.participant_id)
        p = _paths()
        p_dir = p["participants"] / pid
        p_dir.mkdir(parents=True, exist_ok=True)

        img_bytes = _decode_data_uri_bytes(req.image_base64)
        if len(img_bytes) < 500:
            raise HTTPException(status_code=400, detail="Invalid reference face image")

        ref_path = p_dir / "reference_face.jpg"
        ref_path.write_bytes(img_bytes)
        meta = {
            "participant_id": pid,
            "gender": req.gender,
            "wears_glasses": req.wears_glasses,
            "lighting_note": req.lighting_note,
            "reference_face_relpath": f"participants/{pid}/reference_face.jpg",
            "enrolled_at_utc": datetime.now(timezone.utc).isoformat(),
        }
        (p_dir / "meta.json").write_text(json.dumps(meta, indent=2, ensure_ascii=False), encoding="utf-8")
        return {"saved": True, "participant": meta}

    @app.post("/api/frames")
    async def save_frame_sample(req: SaveFrameSampleRequest):
        sid = _sanitize_id(req.sample_id)
        pid = _sanitize_id(req.participant_id)
        p = _paths()

        img_bytes = _decode_data_uri_bytes(req.image_base64)
        if len(img_bytes) < 500:
            raise HTTPException(status_code=400, detail="Invalid frame JPEG payload")

        rel_img = f"frames/{sid}.jpg"
        (p["root"] / rel_img).write_bytes(img_bytes)

        tags = list(dict.fromkeys([*(req.slice_tags or []), f"participant_{pid}"]))
        effective_event = req.expected_event
        effective_violation = req.is_violation
        # Khóa an toàn tự động: Hễ người dùng đã vẽ hộp vật thể cấm (điện thoại/sách/laptop) lên ảnh,
        # bắt buộc đồng bộ `is_violation = True` và `expected_event` khớp loại hộp để tránh lưu nhầm nhãn False!
        if req.prohibited_boxes:
            effective_violation = True
            if effective_event == "CAMERA_NORMAL":
                effective_event = req.prohibited_boxes[0].event_type

        manifest_entry = {
            "sample_id": sid,
            "image_path": rel_img,
            "slice_tags": tags,
            "ground_truth": {
                "face_count": req.face_count,
                "head_pose": None,
                "prohibited_boxes": [b.model_dump() for b in req.prohibited_boxes],
                "expected_event": effective_event,
                "is_violation": effective_violation,
            },
        }
        total = _upsert_jsonl_by_key(p["frames_manifest"], "sample_id", manifest_entry)
        return {"saved": True, "sample_id": sid, "totalFrames": total, "entry": manifest_entry}

    @app.post("/api/sessions")
    async def save_session_video(
        session_id: str = Form(...),
        participant_id: str = Form("P01"),
        scenario_type: str = Form("CORE_BEHAVIORAL"),
        is_cheating_session: str = Form("false"),
        duration_sec: float = Form(30.0),
        slice_tags_json: str = Form("[]"),
        intervals_json: str = Form("[]"),
        video: UploadFile = File(...),
    ):
        sid = _sanitize_id(session_id)
        pid = _sanitize_id(participant_id)
        p = _paths()

        raw_video = await video.read()
        if len(raw_video) < 1000:
            raise HTTPException(status_code=400, detail="Uploaded session video is empty or too short")

        ext = ".mp4" if (video.filename or "").lower().endswith(".mp4") else ".webm"
        rel_video = f"sessions/{sid}{ext}"
        (p["root"] / rel_video).write_bytes(raw_video)

        ref_candidate = p["participants"] / pid / "reference_face.jpg"
        ref_rel = f"participants/{pid}/reference_face.jpg" if ref_candidate.exists() else None
        tags = list(dict.fromkeys([*json.loads(slice_tags_json or "[]"), f"participant_{pid}"]))
        intervals = json.loads(intervals_json or "[]")

        manifest_entry = {
            "session_id": sid,
            "participant_id": pid,
            "video_path": rel_video,
            "reference_face_path": ref_rel,
            "scenario_type": scenario_type,
            "is_cheating_session": str(is_cheating_session).lower() in ("true", "1", "yes"),
            "duration_sec": max(1.0, float(duration_sec)),
            "slice_tags": tags,
            "ground_truth_intervals": intervals,
            "frames": [],
        }
        total = _upsert_jsonl_by_key(p["sessions_manifest"], "session_id", manifest_entry)
        return {
            "saved": True,
            "session_id": sid,
            "sizeKb": round(len(raw_video) / 1024, 1),
            "totalSessions": total,
            "entry": manifest_entry,
        }

    @app.post("/api/asr")
    async def save_asr_recording(
        sample_id: str = Form(...),
        participant_id: str = Form("P01"),
        language: str = Form("vi"),
        reference_text: str = Form(...),
        technical_terms_json: str = Form("[]"),
        slice_tags_json: str = Form("[]"),
        audio: UploadFile = File(...),
    ):
        sid = _sanitize_id(sample_id)
        pid = _sanitize_id(participant_id)
        p = _paths()

        raw_audio = await audio.read()
        if len(raw_audio) < 400:
            raise HTTPException(status_code=400, detail="Uploaded audio clip is empty")

        rel_wav = f"asr/{sid}.wav"
        dest_wav = p["root"] / rel_wav
        duration_s = _ensure_16khz_mono_pcm_wav(raw_audio, dest_wav)

        tags = list(dict.fromkeys([*json.loads(slice_tags_json or "[]"), f"speaker_{pid}"]))
        terms = json.loads(technical_terms_json or "[]")
        manifest_entry = {
            "sample_id": sid,
            "audio_path": rel_wav,
            "language": language,
            "reference_text": reference_text.strip(),
            "technical_terms": terms,
            "domain_glossary": None,
            "slice_tags": tags,
        }
        total = _upsert_jsonl_by_key(p["asr_manifest"], "sample_id", manifest_entry)
        return {
            "saved": True,
            "sample_id": sid,
            "durationSec": duration_s,
            "totalAsr": total,
            "entry": manifest_entry,
        }

    @app.delete("/api/item/{kind}/{item_id}")
    async def delete_captured_item(kind: str, item_id: str):
        sid = _sanitize_id(item_id)
        p = _paths()
        if kind == "frames":
            ok = _delete_jsonl_by_key(p["frames_manifest"], "sample_id", sid)
            (p["frames"] / f"{sid}.jpg").unlink(missing_ok=True)
        elif kind == "sessions":
            ok = _delete_jsonl_by_key(p["sessions_manifest"], "session_id", sid)
            for ext in (".webm", ".mp4"):
                (p["sessions"] / f"{sid}{ext}").unlink(missing_ok=True)
        elif kind == "asr":
            ok = _delete_jsonl_by_key(p["asr_manifest"], "sample_id", sid)
            (p["asr"] / f"{sid}.wav").unlink(missing_ok=True)
        else:
            raise HTTPException(status_code=400, detail="Unsupported item kind")
        return {"deleted": ok, "id": sid}

    @app.post("/api/run-eval")
    async def trigger_local_dataset_evaluation(req: RunLocalEvalRequest):
        """Chạy kiểm chứng ngay bộ dữ liệu vừa thu trong tiến trình con sạch để test luồng từ đầu tới cuối."""
        p = _paths()
        results: Dict[str, Any] = {}

        if req.target in ("proctoring", "all") and p["frames_manifest"].exists():
            frames_rows = _read_jsonl(p["frames_manifest"])
            if frames_rows:
                # Lọc chỉ lấy các phiên CORE để chấm 4 kiến trúc hiện tại (tách các phiên dự trữ mở rộng EXT_*)
                core_sessions_path = p["root"] / "_core_sessions_eval.jsonl"
                all_sessions = _read_jsonl(p["sessions_manifest"])
                core_sessions = [
                    s for s in all_sessions if not str(s.get("scenario_type", "")).startswith("EXT_")
                ]
                cmd = [
                    sys.executable,
                    "-m",
                    "evals.proctoring.runner",
                    "--mode",
                    "dataset",
                    "--variant",
                    "all",
                    "--yolo-ablation",
                    "--frames",
                    str(p["frames_manifest"]),
                    "--report-name",
                    "cv_local_dataset_eval",
                ]
                if core_sessions:
                    core_sessions_path.write_text(
                        "\n".join(json.dumps(s, ensure_ascii=False) for s in core_sessions) + "\n",
                        encoding="utf-8",
                    )
                    cmd.extend(["--sessions", str(core_sessions_path)])

                proc = subprocess.run(
                    cmd, cwd=str(SERVICE_ROOT), capture_output=True, text=True, timeout=300
                )
                if proc.returncode != 0:
                    raise HTTPException(
                        status_code=500,
                        detail=f"Proctoring eval failed: {proc.stderr[-600:] or proc.stdout[-600:]}",
                    )
                rep_json = SERVICE_ROOT / "evals" / "reports" / "cv_local_dataset_eval.json"
                rep_data = json.loads(rep_json.read_text(encoding="utf-8"))
                results["proctoring"] = {
                    "reportMarkdown": str(rep_json.with_suffix(".md")),
                    "variants": {
                        k: {
                            "faceCountMacroF1": v["frameLevel"]["faceCount"]["macroF1"],
                            "frameFPR": v["frameLevel"]["binaryViolation"]["falsePositiveRate"],
                            "frameF1": v["frameLevel"]["binaryViolation"]["f1"],
                            "objectF1": v["frameLevel"]["objectDetection"]["f1"],
                            "sessionFAR": v["sessionLevel"]["sessionFalseAccusationRate"],
                            "sessionRecall": v["sessionLevel"]["cheatingSessionRecall"],
                        }
                        for k, v in (rep_data.get("variants") or {}).items()
                        if k in ("v0", "v1", "v2a", "v2b")
                    },
                    "yoloAblation": {
                        m: {
                            "objectF1": d["objectDetection"]["f1"],
                            "cudaP50Ms": (d.get("cudaLatency") or {}).get("p50Ms"),
                            "cpuP50Ms": d["cpuFallbackLatency"]["p50Ms"],
                        }
                        for m, d in (rep_data.get("yoloAblation") or {}).items()
                    },
                }

        if req.target in ("asr", "all") and p["asr_manifest"].exists():
            asr_rows = _read_jsonl(p["asr_manifest"])
            if asr_rows:
                cmd_asr = [
                    sys.executable,
                    "-m",
                    "evals.asr.runner",
                    "--mode",
                    "dataset",
                    "--variant",
                    "all",
                    "--manifest",
                    str(p["asr_manifest"]),
                    "--report-name",
                    "asr_local_dataset_eval",
                ]
                proc_asr = subprocess.run(
                    cmd_asr, cwd=str(SERVICE_ROOT), capture_output=True, text=True, timeout=300
                )
                if proc_asr.returncode != 0:
                    raise HTTPException(
                        status_code=500,
                        detail=f"ASR eval failed: {proc_asr.stderr[-600:] or proc_asr.stdout[-600:]}",
                    )
                asr_json = SERVICE_ROOT / "evals" / "reports" / "asr_local_dataset_eval.json"
                asr_data = json.loads(asr_json.read_text(encoding="utf-8"))
                results["asr"] = {
                    "reportMarkdown": str(asr_json.with_suffix(".md")),
                    "tiers": {
                        k: {
                            "model": v.get("modelSize"),
                            "variant": v.get("variant"),
                            "wer": v["corpusWer"],
                            "cer": v["corpusCer"],
                            "termRecall": v["technicalTermRecall"],
                            "rtf": v["realTimeFactorRtf"],
                            "samples": v.get("samples", []),
                        }
                        for k, v in (asr_data.get("variants") or {}).items()
                    },
                }

        if not results:
            raise HTTPException(
                status_code=400,
                detail="Chưa có mẫu ảnh tĩnh hoặc mẫu ghi âm nào được lưu để chạy chấm thử.",
            )
        from evals.run_all import inspect_local_dataset_coverage

        return {
            "ok": True,
            "evaluatedAtUtc": datetime.now(timezone.utc).isoformat(),
            "datasetDiagnostics": inspect_local_dataset_coverage(p["root"]),
            "results": results,
        }

    return app


app = create_collector_app()


def main() -> None:
    parser = argparse.ArgumentParser(description="Khởi chạy Local Raw Data Collection Studio (0% AI Overhead)")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8099)
    parser.add_argument("--dataset-dir", type=str, default=str(DEFAULT_DATASET_DIR))
    args = parser.parse_args()

    os.environ["COLLECTOR_DATASET_DIR"] = str(Path(args.dataset_dir).resolve())
    studio_app = create_collector_app(Path(args.dataset_dir).resolve())
    print(f"\n==================================================================")
    print(f"  3T LOCAL RAW DATA STUDIO RUNNING AT: http://{args.host}:{args.port}")
    print(f"  Dataset Output Dir: {Path(args.dataset_dir).resolve()}")
    print(f"  Zero-AI Capture Mode: 0% GPU Load During Recording")
    print(f"==================================================================\n")
    uvicorn.run(studio_app, host=args.host, port=args.port, log_level="info")


if __name__ == "__main__":
    main()
