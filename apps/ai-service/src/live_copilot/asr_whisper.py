"""
Speech Intelligence & Post-Session ASR Pipeline (`asr_whisper.py`)
------------------------------------------------------------------
Multi-tier audio/video transcription & WebVTT subtitle alignment:
1. Native WAV / FFmpeg 16kHz Mono `float32` waveform loader + Acoustic RMS Voice Activity Detection (VAD).
2. Tier-1 Neural ASR: `Faster-Whisper` (`CTranslate2` FP16 on CUDA with automatic `INT8` CPU fallback
   when `cublas`/`cudnn` runtime DLLs are absent, passing `float32` waveform directly to bypass PyAV bugs).
   Supports both `pipeline_mode='v0'` (unprompted baseline) and `pipeline_mode='v1'` (domain-glossary
   `initial_prompt` conditioning + Silero VAD + canonical technical term post-normalization).
3. Tier-2 Multimodal Audio Fallback: Companion `.vtt` alignment or Gemini Audio REST API.
"""

import asyncio
import base64
from concurrent.futures import ThreadPoolExecutor
import gc
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import threading
from typing import Any, Dict, List, Optional, Tuple
import wave
import numpy as np

from ..core.config import (
    mask_api_key,
    settings,
)
from ..core.llm_gateway import (
    build_gemini_attempt_plan,
    get_http_client,
    mark_key_model_cooldown,
)
from ..core.logging import logger
from ..core.model_registry import WHISPER_MODELS_DIR, has_package, resolve_compute_device

# Bộ thuật ngữ nền tảng dự phòng tối thiểu — chỉ dùng khi gọi rời rạc hoàn toàn không có ngữ cảnh khóa học/slide.
FALLBACK_MINIMAL_ASR_GLOSSARY = (
    "Bài giảng công nghệ thông tin: Python, SQL, PostgreSQL, FastAPI, Docker, REST API, AI."
)
# Giữ hằng số tương thích ngược cho các bài kiểm thử cũ import trực tiếp tên biến này.
DEFAULT_EDUTECH_ASR_GLOSSARY = (
    "Bài giảng công nghệ thông tin 3T Academy: "
    "pgvector, HNSW, IVFFlat, cosine distance, Reciprocal Rank Fusion, RRF, Cross-Encoder, Reranker, "
    "LangGraph, CRAG, FastAPI, Pydantic, Pytest, Python asyncio, Event Loop, ThreadPoolExecutor, "
    "PostgreSQL, SQLSTATE 40P01, SQLSTATE 23505, SELECT FOR UPDATE, Idempotent Webhook, "
    "Transactional Outbox, Circuit Breaker, Apache Kafka, PySpark, Structured Streaming, "
    "Broadcast Hash Join, Watermarking, Medallion Lakehouse, Apache Iceberg, Window Functions, DENSE_RANK."
)

# Các từ tiếng Anh/Việt phổ thông không cần đưa vào prompt mồi của Whisper để tiết kiệm cửa sổ 224 tokens.
_COMMON_NON_TECH_WORDS = frozenset(
    {
        "THE", "AND", "FOR", "WITH", "FROM", "THIS", "THAT", "NULL", "TRUE", "FALSE",
        "TRONG", "NGOÀI", "KHI", "CHO", "CỦA", "NHƯ", "VỚI", "BÀI", "BUỔI", "KHÓA", "HỌC",
        "PHẦN", "CHƯƠNG", "MỤC", " BẢNG", "DÒNG", "CỘT", "NGƯỜI", "DÙNG", "HỆ", "THỐNG",
    }
)


def extract_dynamic_technical_glossary(
    context_texts: List[str],
    title_context: str = "",
    max_terms: int = 36,
    max_chars: int = 560,
) -> str:
    """Trích xuất động từ điển thuật ngữ kỹ thuật từ Tiêu đề & Slide/Học liệu của ĐÚNG buổi học (`< 180 tokens`).

    Giải quyết triệt để 3 nhược điểm của Glossary cố định:
      1. Không bị tràn cửa sổ ngữ cảnh `224 tokens` của bộ giải mã Whisper khi nền tảng mở thêm hàng chục môn mới.
      2. Không gây thiên kiến từ đồng âm chéo môn (buổi học SQL không bị nhồi từ khóa Big Data/CV).
      3. Hoàn toàn tự động khi giảng viên tải Slide bài giảng mới lên (`ATTACHMENT_DOC`) mà không cần sửa code.
    """
    term_scores: Dict[str, float] = {}
    canonical_surface: Dict[str, str] = {}

    def _add_candidate(raw_term: str, weight: float) -> None:
        cleaned = re.sub(r"\s+", " ", raw_term.strip(" `\"'.,:;()[]{}<>|/\\")).strip()
        if len(cleaned) < 2 or len(cleaned) > 38:
            return
        if cleaned.upper() in _COMMON_NON_TECH_WORDS or cleaned.isdigit():
            return
        key = cleaned.lower()
        term_scores[key] = term_scores.get(key, 0.0) + weight
        # Ưu tiên giữ chữ viết hoa chuẩn (ví dụ 'FastAPI' thay vì 'fastapi')
        prev = canonical_surface.get(key)
        if prev is None or (sum(1 for c in cleaned if c.isupper()) > sum(1 for c in prev if c.isupper())):
            canonical_surface[key] = cleaned

    sources: List[Tuple[str, float]] = []
    if title_context.strip():
        sources.append((title_context, 4.0))
    for txt in context_texts:
        if txt and txt.strip():
            sources.append((txt, 1.0))

    for blob, base_w in sources:
        # 1. Các định danh nằm trong dấu backtick code Markdown (`pgvector`, `SELECT FOR UPDATE`, `DENSE_RANK()`)
        for m in re.finditer(r"`([^`\n]{2,38})`", blob):
            _add_candidate(m.group(1).rstrip("()"), base_w * 3.0)

        # 2. Cụm thuật ngữ tiếng Anh viết hoa / CamelCase / Gạch nối / Mã lỗi (Cross-Encoder, Reciprocal Rank Fusion, SQLSTATE 40P01)
        for m in re.finditer(
            r"\b(?:[A-Z]{2,}[0-9A-Z_-]*(?:\s+[0-9A-Z_]{2,})?|[A-Z][a-z]+(?:-[A-Z][a-z]+)+|[A-Z][a-z]+[A-Z][A-Za-z0-9]*|(?:[A-Z][a-z]+\s+){1,2}[A-Z][a-z]+)\b",
            blob,
        ):
            cand = m.group(0)
            # Loại trừ từ đầu câu tiếng Việt thông thường chỉ có 1 chữ hoa đầu tiên và chứa dấu tiếng Việt
            if any(ord(ch) > 127 for ch in cand):
                continue
            _add_candidate(cand, base_w * 2.2)

        # 3. Các thuật ngữ kỹ thuật viết thường phổ biến bằng chữ Latinh không dấu (pgvector, cosine, asyncio, webhook, idempotent, reranker)
        for m in re.finditer(r"\b[a-z][a-z0-9_-]{3,24}\b", blob):
            w = m.group(0)
            if any(ord(ch) > 127 for ch in w):
                continue
            if re.search(r"(?:vector|rank|graph|spark|sql|api|sync|hook|cache|onnx|cuda|stream|join|lock|idem|embed|cosine|chunk)", w):
                _add_candidate(w, base_w * 1.8)

    if not term_scores:
        return FALLBACK_MINIMAL_ASR_GLOSSARY

    ranked_keys = sorted(term_scores.keys(), key=lambda k: term_scores[k], reverse=True)[:max_terms]
    chosen_terms = [canonical_surface[k] for k in ranked_keys]

    header = f"Bài giảng {title_context.strip()}: " if title_context.strip() else "Bài giảng kỹ thuật CNTT: "
    prompt = header + ", ".join(chosen_terms) + "."
    if len(prompt) > max_chars:
        trimmed: List[str] = []
        cur_len = len(header) + 2
        for t in chosen_terms:
            if cur_len + len(t) + 2 > max_chars:
                break
            trimmed.append(t)
            cur_len += len(t) + 2
        prompt = header + ", ".join(trimmed) + "."
    return prompt

# Bảng chuẩn hóa chính tả hậu kỳ nhẹ cho các cụm thuật ngữ lập trình hay bị tách khoảng trắng bởi ASR.
CANONICAL_TECH_REPLACEMENTS: Tuple[Tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"\bpg\s+vector\b", re.IGNORECASE), "pgvector"),
    (re.compile(r"\bh\s+nsw\b", re.IGNORECASE), "HNSW"),
    (re.compile(r"\bivf\s+flat\b", re.IGNORECASE), "IVFFlat"),
    (re.compile(r"\bfast\s+api\b", re.IGNORECASE), "FastAPI"),
    (re.compile(r"\b(?:pie|py)\s+spark\b", re.IGNORECASE), "PySpark"),
    (re.compile(r"\b(?:pie|py|pai)\s+torch\b", re.IGNORECASE), "PyTorch"),
    (re.compile(r"\bopen\s+cv\b", re.IGNORECASE), "OpenCV"),
    (re.compile(r"\blang\s+graph\b", re.IGNORECASE), "LangGraph"),
    (re.compile(r"\blang\s+chain\b", re.IGNORECASE), "LangChain"),
    (re.compile(r"\bpostgre\s+sql\b", re.IGNORECASE), "PostgreSQL"),
    (re.compile(r"\btype\s+script\b", re.IGNORECASE), "TypeScript"),
    (re.compile(r"\bnode\s+js\b", re.IGNORECASE), "Node.js"),
    (re.compile(r"\bcross\s+encoder\b", re.IGNORECASE), "Cross-Encoder"),
    (re.compile(r"\bdata\s+drift\b", re.IGNORECASE), "Data Drift"),
    (re.compile(r"\bmodel\s+drift\b", re.IGNORECASE), "Model Drift"),
    (re.compile(r"\bthread\s+pool\s+executor\b", re.IGNORECASE), "ThreadPoolExecutor"),
    (re.compile(r"\bdense\s+rank\b", re.IGNORECASE), "DENSE_RANK"),
)

_asr_executor = ThreadPoolExecutor(
    max_workers=max(1, min(4, (os.cpu_count() or 2))),
    thread_name_prefix="whisper-asr",
)
_whisper_lock = threading.Lock()
_whisper_cache: Dict[Tuple[str, str], Any] = {}
_whisper_force_cpu: bool = False


def normalize_technical_transcript(text: str) -> str:
    """Chuẩn hóa nhẹ các tên riêng công nghệ bị tách rời sau bước giải mã âm học."""
    out = re.sub(r"\s+", " ", (text or "").strip())
    for pattern, canonical in CANONICAL_TECH_REPLACEMENTS:
        out = pattern.sub(canonical, out)
    return out


def _hf_repo_slug(repo_id: str) -> str:
    """Suy ra thư mục cache HF Hub cục bộ (`models--org--name`) từ một repo id chuẩn (`org/name`)."""
    return "models--" + repo_id.strip().strip("/").replace("/", "--")


def _is_whisper_size_cached(size_name: str) -> bool:
    slug = (
        "mobiuslabsgmbh--faster-whisper-large-v3-turbo"
        if size_name in ("large-v3-turbo", "turbo")
        else f"Systran--faster-whisper-{size_name}"
    )
    cand_dir = WHISPER_MODELS_DIR / f"models--{slug}" / "snapshots"
    return cand_dir.exists() and any(p.name == "model.bin" for p in cand_dir.rglob("model.bin"))


def _is_hf_repo_cached(repo_id: str) -> bool:
    """Kiểm tra một repo CTranslate2 bất kỳ (ví dụ PhoWhisper) đã có trọng số `model.bin` trong cache cục bộ."""
    if not repo_id.strip():
        return False
    cand_dir = WHISPER_MODELS_DIR / _hf_repo_slug(repo_id) / "snapshots"
    return cand_dir.exists() and any(p.name == "model.bin" for p in cand_dir.rglob("model.bin"))


def resolve_effective_whisper_size(
    model_size_override: Optional[str] = None, device: str = "cuda"
) -> str:
    """Chọn động model Whisper: ở chế độ `auto`, ưu tiên `large-v3-turbo -> small -> base` trên GPU và `small -> base` trên CPU."""
    raw = (model_size_override or settings.WHISPER_MODEL_SIZE or "auto").strip()
    if raw.lower() != "auto":
        return raw
    candidates = (
        ("large-v3-turbo", "small", "base")
        if device == "cuda"
        else ("small", "base")
    )
    for cand in candidates:
        if _is_whisper_size_cached(cand):
            return cand
    return "base"


def resolve_effective_whisper_model_id(
    model_size_override: Optional[str] = None,
    device: str = "cuda",
    language: str = "vi",
) -> str:
    """Chọn model Whisper hiệu lực: ưu tiên repo CTranslate2 chuyên biệt tiếng Việt (`WHISPER_VI_MODEL`, ví dụ PhoWhisper)
    khi ngôn ngữ là `vi` và không bị `model_size_override` ép buộc tường minh, nếu không thì rơi về Whisper đa ngôn ngữ như cũ.
    """
    vi_repo = (getattr(settings, "WHISPER_VI_MODEL", "") or "").strip()
    is_vietnamese = (language or "").strip().lower() in ("vi", "vie", "vietnamese")
    if vi_repo and is_vietnamese and not model_size_override:
        return vi_repo
    return resolve_effective_whisper_size(model_size_override, device=device)


def _get_whisper_model(
    model_size_override: Optional[str] = None, force_cpu: bool = False, language: str = "vi"
) -> Tuple[Any, str]:
    """Khởi tạo lười `Faster-Whisper` theo `(model_size, device)`, tự động tối ưu `int8_float16` cho `large-v3-turbo` trên VRAM 4GB.

    Khi `WHISPER_VI_MODEL` được cấu hình và `language == "vi"`, nạp repo CTranslate2 chuyên biệt tiếng Việt
    (ví dụ PhoWhisper) thay cho Whisper đa ngôn ngữ gốc, vì Whisper đa ngôn ngữ nhận dạng tiếng Việt có dấu
    (nói nhanh, pha trộn Anh-Việt) kém hơn đáng kể so với model được huấn luyện chuyên biệt (xem `evals/reports/asr_local_dataset_eval.md`).
    """
    global _whisper_force_cpu
    if not has_package("faster_whisper"):
        return None, "unavailable"

    use_cpu = force_cpu or _whisper_force_cpu
    device = "cpu" if use_cpu else resolve_compute_device()
    model_size = resolve_effective_whisper_model_id(model_size_override, device=device, language=language)
    cache_key = (model_size, device)

    if cache_key in _whisper_cache:
        return _whisper_cache[cache_key], device

    with _whisper_lock:
        if cache_key in _whisper_cache:
            return _whisper_cache[cache_key], device
        try:
            from faster_whisper import WhisperModel

            if device == "cpu":
                compute_type = "int8"
            else:
                # Luôn dùng int8_float16 trên GPU 4GB để giảm một nửa VRAM và tránh lỗi CTranslate2 'bad allocation'
                compute_type = "int8_float16"

            WHISPER_MODELS_DIR.mkdir(parents=True, exist_ok=True)
            cpu_threads = max(2, min(8, (os.cpu_count() or 4))) if device == "cpu" else 0
            instance = WhisperModel(
                model_size,
                device=device,
                compute_type=compute_type,
                cpu_threads=cpu_threads,
                download_root=str(WHISPER_MODELS_DIR),
            )
            _whisper_cache[cache_key] = instance
            return instance, device
        except Exception as exc:
            if device != "cpu":
                logger.warning("CUDA Whisper init failed, retrying on CPU int8", error=str(exc))
                _whisper_force_cpu = True
                return _get_whisper_model(
                    model_size_override=model_size_override, force_cpu=True, language=language
                )
            if model_size == (getattr(settings, "WHISPER_VI_MODEL", "") or "").strip():
                # Repo tiếng Việt chuyên biệt lỗi tải/khởi tạo (mạng, repo sai tên...) -> rơi về Whisper đa ngôn ngữ gốc.
                logger.warning(
                    "WHISPER_VI_MODEL init failed, falling back to multilingual Whisper",
                    repo=model_size,
                    error=str(exc),
                )
                return _get_whisper_model(model_size_override="auto", force_cpu=force_cpu, language="")
            logger.warning("Faster-Whisper initialization skipped", error=str(exc))
            return None, "unavailable"


def format_vtt_timestamp(sec: float) -> str:
    """Chuyển số giây thực sang chuỗi dấu thời gian chuẩn WebVTT định dạng `HH:MM:SS.mmm`."""
    sec = max(0.0, float(sec))
    ms = int(round((sec - math.floor(sec)) * 1000))
    total_s = int(math.floor(sec))
    if ms >= 1000:
        ms -= 1000
        total_s += 1
    h = total_s // 3600
    m = (total_s % 3600) // 60
    s = total_s % 60
    return f"{h:02d}:{m:02d}:{s:02d}.{ms:03d}"


def build_webvtt_from_segments(segments: List[Dict[str, Any]]) -> str:
    """Xuất danh sách các đoạn phụ đề (`startSec`, `endSec`, `text`) sang nội dung file phụ đề chuẩn HTML5 `WEBVTT`."""
    lines = ["WEBVTT", ""]
    for idx, seg in enumerate(segments, start=1):
        start_ts = format_vtt_timestamp(float(seg.get("startSec", 0.0)))
        end_ts = format_vtt_timestamp(float(seg.get("endSec", 0.0)))
        text = str(seg.get("text", "")).strip()
        if not text:
            continue
        lines.append(str(idx))
        lines.append(f"{start_ts} --> {end_ts}")
        lines.append(text)
        lines.append("")
    return "\n".join(lines)


def parse_webvtt_file(vtt_path: Path) -> List[Dict[str, Any]]:
    """Đọc và phân tích file phụ đề `.vtt` có sẵn thành danh sách các đoạn thoại có cấu trúc."""
    raw = vtt_path.read_text(encoding="utf-8", errors="ignore")
    blocks = re.split(r"\n\s*\n", raw.strip())
    ts_re = re.compile(
        r"(?:(\d{2}):)?(\d{2}):(\d{2})[.,](\d{3})\s*-->\s*(?:(\d{2}):)?(\d{2}):(\d{2})[.,](\d{3})"
    )

    def _to_sec(h: Optional[str], m: str, s: str, ms: str) -> float:
        return int(h or 0) * 3600 + int(m) * 60 + int(s) + int(ms) / 1000.0

    segments: List[Dict[str, Any]] = []
    for blk in blocks:
        lines = [ln.strip() for ln in blk.splitlines() if ln.strip()]
        if not lines or lines[0].upper().startswith("WEBVTT"):
            continue
        ts_idx = -1
        match = None
        for i, ln in enumerate(lines):
            m = ts_re.search(ln)
            if m:
                ts_idx = i
                match = m
                break
        if match and ts_idx >= 0:
            start_s = _to_sec(match.group(1), match.group(2), match.group(3), match.group(4))
            end_s = _to_sec(match.group(5), match.group(6), match.group(7), match.group(8))
            text = " ".join(lines[ts_idx + 1 :]).strip()
            if text:
                segments.append(
                    {
                        "startSec": round(start_s, 2),
                        "endSec": round(end_s, 2),
                        "text": text,
                        "confidence": 0.98,
                    }
                )
    return segments


def load_wav16k_float32(wav_path: Path) -> np.ndarray:
    """Đọc file WAV PCM và chuyển thẳng sang mảng sóng âm đơn kênh `16kHz float32` trong `[-1.0, 1.0]`.

    Truyền mảng `np.ndarray` trực tiếp vào `WhisperModel.transcribe(waveform)` giúp bỏ qua hoàn toàn
    bộ giải mã `PyAV` bị lỗi `metadata_errors` trên một số bản dựng Windows.
    """
    with wave.open(str(wav_path), "rb") as wf:
        n_channels = wf.getnchannels()
        sampwidth = wf.getsampwidth()
        sr = wf.getframerate()
        raw_bytes = wf.readframes(wf.getnframes())

    if sampwidth == 2:
        pcm = np.frombuffer(raw_bytes, dtype=np.int16).astype(np.float32) / 32768.0
    elif sampwidth == 4:
        pcm = np.frombuffer(raw_bytes, dtype=np.int32).astype(np.float32) / 2147483648.0
    else:
        pcm = (np.frombuffer(raw_bytes, dtype=np.uint8).astype(np.float32) - 128.0) / 128.0

    if n_channels > 1 and pcm.size >= n_channels:
        pcm = pcm[: (pcm.size // n_channels) * n_channels].reshape(-1, n_channels).mean(axis=1)

    if sr != 16000 and pcm.size > 0 and sr > 0:
        target_len = max(1, int(round(pcm.size * (16000.0 / float(sr)))))
        x_old = np.linspace(0.0, 1.0, num=pcm.size, endpoint=False)
        x_new = np.linspace(0.0, 1.0, num=target_len, endpoint=False)
        pcm = np.interp(x_new, x_old, pcm).astype(np.float32)

    return np.ascontiguousarray(pcm, dtype=np.float32)


def _decode_media_via_pyav_16k_wav(input_media_path: Path, out_wav_path: Path) -> bool:
    """Giải mã trực tiếp mọi container video/audio (`.mp4`, `.webm`, `.mkv`, `.mp3`, `.ogg`) sang `16kHz Mono PCM WAV` qua `PyAV`."""
    try:
        import av

        container = av.open(str(input_media_path))
        audio_streams = [s for s in container.streams if s.type == "audio"]
        if not audio_streams:
            container.close()
            return False

        resampler = av.AudioResampler(format="s16", layout="mono", rate=16000)
        pcm_chunks: List[bytes] = []
        for frame in container.decode(audio=0):
            out_frames = resampler.resample(frame)
            if not isinstance(out_frames, list):
                out_frames = [out_frames] if out_frames is not None else []
            for of in out_frames:
                arr = of.to_ndarray()
                pcm_chunks.append(arr.astype(np.int16, copy=False).tobytes())

        flushed = resampler.resample(None)
        if flushed:
            if not isinstance(flushed, list):
                flushed = [flushed]
            for of in flushed:
                arr = of.to_ndarray()
                pcm_chunks.append(arr.astype(np.int16, copy=False).tobytes())
        container.close()

        if not pcm_chunks:
            return False

        with wave.open(str(out_wav_path), "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(16000)
            wf.writeframes(b"".join(pcm_chunks))
        return out_wav_path.exists() and out_wav_path.stat().st_size > 512
    except Exception as exc:
        logger.debug("PyAV 16kHz extraction skipped, trying FFmpeg CLI", error=str(exc))
        return False


def extract_pcm16k_wav(input_media_path: Path, out_wav_path: Path) -> bool:
    """Chuẩn hóa âm thanh đầu vào về `16kHz Mono 16-bit PCM WAV` (`WAV native -> PyAV -> FFmpeg CLI`)."""
    if input_media_path.suffix.lower() == ".wav":
        try:
            waveform = load_wav16k_float32(input_media_path)
            if waveform.size > 0:
                if input_media_path.resolve() != out_wav_path.resolve():
                    pcm_i16 = np.clip(waveform * 32767.0, -32768.0, 32767.0).astype(np.int16)
                    with wave.open(str(out_wav_path), "wb") as wf:
                        wf.setnchannels(1)
                        wf.setsampwidth(2)
                        wf.setframerate(16000)
                        wf.writeframes(pcm_i16.tobytes())
                else:
                    shutil.copyfile(input_media_path, out_wav_path)
                return out_wav_path.exists() and out_wav_path.stat().st_size > 256
        except Exception:
            pass

    if _decode_media_via_pyav_16k_wav(input_media_path, out_wav_path):
        return True

    try:
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-i",
                str(input_media_path),
                "-vn",
                "-ac",
                "1",
                "-ar",
                "16000",
                "-acodec",
                "pcm_s16le",
                str(out_wav_path),
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        return out_wav_path.exists() and out_wav_path.stat().st_size > 512
    except Exception as exc:
        logger.warning("FFmpeg PCM extraction failed", error=str(exc))
        return False


def analyze_acoustic_vad(wav_path: Path, frame_ms: int = 30) -> Dict[str, Any]:
    """Phát hiện hoạt động giọng nói (Acoustic VAD) bằng năng lượng ngắn hạn RMS thích nghi nền tạp âm."""
    samples = load_wav16k_float32(wav_path)
    sr = 16000
    duration_sec = round(len(samples) / float(sr), 2)
    if len(samples) == 0:
        return {"durationSec": 0.0, "speechRatio": 0.0, "voicedIntervalsCount": 0, "voicedIntervals": []}

    win = max(1, int(sr * (frame_ms / 1000.0)))
    num_wins = len(samples) // win
    if num_wins == 0:
        return {
            "durationSec": duration_sec,
            "speechRatio": 1.0,
            "voicedIntervalsCount": 1,
            "voicedIntervals": [[0.0, duration_sec]],
        }

    trimmed = samples[: num_wins * win].reshape(num_wins, win)
    rms_energy = np.sqrt(np.mean(trimmed * trimmed, axis=1))
    noise_floor = float(np.percentile(rms_energy, 15))
    energy_thresh = max(0.008, noise_floor * 2.2)

    voiced_mask = rms_energy >= energy_thresh
    speech_ratio = round(float(np.mean(voiced_mask)), 3)

    intervals: List[List[float]] = []
    in_speech = False
    seg_start = 0.0
    dt = frame_ms / 1000.0
    for idx, is_voiced in enumerate(voiced_mask):
        t = idx * dt
        if is_voiced and not in_speech:
            in_speech = True
            seg_start = t
        elif not is_voiced and in_speech:
            if t - seg_start >= 0.35:
                intervals.append([round(seg_start, 2), round(t, 2)])
            in_speech = False
    if in_speech and (num_wins * dt - seg_start) >= 0.35:
        intervals.append([round(seg_start, 2), round(num_wins * dt, 2)])

    merged: List[List[float]] = []
    for iv in intervals:
        if merged and (iv[0] - merged[-1][1]) <= 0.45:
            merged[-1][1] = iv[1]
        else:
            merged.append(iv)

    return {
        "durationSec": duration_sec,
        "speechRatio": speech_ratio,
        "voicedIntervalsCount": len(merged),
        "voicedIntervals": merged[:60],
    }


def _run_faster_whisper_sync(
    wav_path: Path,
    language: str = "vi",
    pipeline_mode: str = "v1",
    domain_glossary: Optional[str] = None,
    model_size_override: Optional[str] = None,
) -> Tuple[List[Dict[str, Any]], str]:
    """Thực thi đồng bộ Faster-Whisper trong worker thread, tự động fallback `CUDA -> CPU int8` nếu thiếu `cublas`."""
    global _whisper_force_cpu
    waveform = load_wav16k_float32(wav_path)
    if waveform.size == 0:
        return [], "EMPTY_AUDIO"

    is_v0 = (pipeline_mode or "v1").strip().lower() == "v0"
    prompt_str = None if is_v0 else (domain_glossary or DEFAULT_EDUTECH_ASR_GLOSSARY)

    for attempt_cpu in (False, True):
        model, active_dev = _get_whisper_model(
            model_size_override=model_size_override, force_cpu=attempt_cpu, language=language
        )
        if model is None:
            return [], "UNAVAILABLE"

        try:
            with _whisper_lock:
                if is_v0:
                    raw_segs, _ = model.transcribe(
                        waveform,
                        language=language,
                        beam_size=1,
                        vad_filter=False,
                    )
                else:
                    raw_segs, _ = model.transcribe(
                        waveform,
                        language=language,
                        beam_size=4,
                        vad_filter=True,
                        vad_parameters={"min_silence_duration_ms": 400},
                        initial_prompt=prompt_str,
                        condition_on_previous_text=False,
                        no_speech_threshold=0.62,
                        compression_ratio_threshold=2.2,
                    )
                seg_list = list(raw_segs)

            parsed_segments: List[Dict[str, Any]] = []
            for s in seg_list:
                txt = (s.text or "").strip()
                if not txt:
                    continue
                if not is_v0:
                    txt = normalize_technical_transcript(txt)
                prob = round(
                    float(math.exp(max(-5.0, min(0.0, getattr(s, "avg_logprob", -0.2))))),
                    3,
                )
                parsed_segments.append(
                    {
                        "startSec": round(float(s.start), 2),
                        "endSec": round(float(s.end), 2),
                        "text": txt,
                        "confidence": prob,
                    }
                )
            vi_repo = (getattr(settings, "WHISPER_VI_MODEL", "") or "").strip()
            is_vi_specialized = bool(vi_repo) and (language or "").strip().lower() in ("vi", "vie", "vietnamese")
            engine_tag = "PHOWHISPER_VI" if is_vi_specialized else "FASTER_WHISPER"
            return parsed_segments, f"{engine_tag}_{active_dev.upper()}"
        except Exception as exc:
            err_msg = str(exc).lower()
            if active_dev != "cpu" and any(
                k in err_msg for k in ("cublas", "cudnn", "cuda", "bad allocation", "out of memory", "alloc")
            ):
                logger.warning(
                    "CUDA runtime/VRAM pressure in CTranslate2; switching Faster-Whisper to CPU int8",
                    error=str(exc),
                )
                _whisper_force_cpu = True
                continue
            logger.warning("Faster-Whisper inference warning", error=str(exc))
            break

    return [], "FALLBACK"


async def _download_remote_media_file(url: str, dest_dir: Path, max_bytes: int = 450 * 1024 * 1024) -> Optional[Path]:
    """Tải an toàn luồng media từ URL R2 / CDN về thư mục tạm (tự động xóa khi kết thúc phiên)."""
    from urllib.parse import urlparse

    parsed = urlparse(url.strip())
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        return None
    host_lower = parsed.hostname.lower()
    if host_lower.startswith("169.254.") or host_lower == "metadata.google.internal":
        logger.warning("Blocked SSRF metadata host in media URL", host=host_lower)
        return None

    path_suffix = Path(parsed.path).suffix.lower()
    ext = path_suffix if path_suffix in (".mp4", ".webm", ".wav", ".mp3", ".ogg", ".mkv", ".m4a") else ".mp4"
    out_file = dest_dir / f"remote_lecture{ext}"

    try:
        client = get_http_client()
        total_written = 0
        async with client.stream("GET", url, follow_redirects=True, timeout=120.0) as resp:
            resp.raise_for_status()
            with out_file.open("wb") as fh:
                async for chunk in resp.aiter_bytes(chunk_size=262144):
                    total_written += len(chunk)
                    if total_written > max_bytes:
                        raise ValueError("Remote media exceeds maximum allowed size (450MB)")
                    fh.write(chunk)
        return out_file if out_file.exists() and out_file.stat().st_size > 256 else None
    except Exception as exc:
        logger.warning("Remote lecture media download skipped", url=url[:120], error=str(exc))
        return None


def build_fine_grained_transcript_windows(
    segments: List[Dict[str, Any]],
    window_sec: float = 30.0,
    overlap_sec: float = 7.0,
) -> List[Dict[str, Any]]:
    """Gom các câu thoại Whisper trọn vẹn theo ranh giới câu thành cửa sổ trượt (`~30s`, gối đầu `~7s`) giữ nguyên `startSec`/`endSec` cho AI Tutor RAG."""
    if not segments:
        return []

    windows: List[Dict[str, Any]] = []
    n = len(segments)
    idx = 0

    while idx < n:
        win_start = float(segments[idx].get("startSec", 0.0))
        win_end = float(segments[idx].get("endSec", win_start + 1.0))
        texts: List[str] = []
        j = idx

        while j < n:
            s_start = float(segments[j].get("startSec", win_end))
            s_end = float(segments[j].get("endSec", s_start + 1.0))
            txt = str(segments[j].get("text") or "").strip()
            if txt:
                texts.append(txt)
            win_end = max(win_end, s_end)
            j += 1
            if (win_end - win_start) >= window_sec and sum(len(t) for t in texts) >= 90:
                break

        joined = " ".join(texts).strip()
        if joined:
            st_mm, st_ss = int(win_start) // 60, int(win_start) % 60
            en_mm, en_ss = int(win_end) // 60, int(win_end) % 60
            windows.append(
                {
                    "startSec": round(win_start, 2),
                    "endSec": round(win_end, 2),
                    "timestampLabel": f"{st_mm:02d}:{st_ss:02d} - {en_mm:02d}:{en_ss:02d}",
                    "content": f"[{st_mm:02d}:{st_ss:02d} - {en_mm:02d}:{en_ss:02d}] {joined}",
                }
            )

        if j >= n:
            break

        # Trượt chỉ số `idx` tới đoạn bắt đầu gần `win_end - overlap_sec` để giữ ngữ cảnh gối đầu
        target_next_sec = max(win_start + 5.0, win_end - overlap_sec)
        next_idx = idx + 1
        while next_idx < j and float(segments[next_idx].get("startSec", 0.0)) < target_next_sec:
            next_idx += 1
        idx = max(idx + 1, min(next_idx, j))

    return windows


async def transcribe_media_pipeline(
    media_path: Optional[str] = None,
    transcript_hint: Optional[str] = None,
    language: str = "vi",
    pipeline_mode: str = "v1",
    domain_glossary: Optional[str] = None,
    model_size_override: Optional[str] = None,
    media_base64: Optional[str] = None,
    media_ext: str = ".mp4",
    enable_vad: Optional[bool] = None,
) -> Dict[str, Any]:
    """Điều phối trọn bộ pipeline nhận dạng giọng nói đa tầng (`Faster-Whisper V0/V1 -> VTT -> Gemini Audio -> VAD Align`)."""
    _ = enable_vad  # Giữ tương thích chữ ký gọi từ mô-đun phỏng vấn & bài giảng
    vad_stats: Dict[str, Any] = {
        "durationSec": 0.0,
        "speechRatio": 0.0,
        "voicedIntervalsCount": 0,
        "voicedIntervals": [],
    }
    segments: List[Dict[str, Any]] = []
    engine_used = "TRANSCRIPT_SEGMENTER"

    with tempfile.TemporaryDirectory() as tmp:
        tmp_dir = Path(tmp)
        resolved_path: Optional[Path] = None

        if media_base64 and media_base64.strip():
            try:
                clean_b64 = re.sub(r"^data:[^;]+;base64,", "", media_base64.strip())
                raw_bytes = base64.b64decode(clean_b64)
                if len(raw_bytes) > 128:
                    safe_ext = media_ext if media_ext.startswith(".") else f".{media_ext}"
                    b64_file = tmp_dir / f"uploaded_media{safe_ext}"
                    b64_file.write_bytes(raw_bytes)
                    resolved_path = b64_file
            except Exception as exc:
                logger.warning("Failed decoding media_base64", error=str(exc))

        if resolved_path is None and media_path:
            trimmed_media = media_path.strip()
            if trimmed_media.lower().startswith(("http://", "https://")):
                resolved_path = await _download_remote_media_file(trimmed_media, tmp_dir)
            else:
                cand = Path(trimmed_media)
                if cand.exists():
                    resolved_path = cand

        wav_path = tmp_dir / "audio_16k.wav"
        has_wav = resolved_path is not None and extract_pcm16k_wav(resolved_path, wav_path)

        if has_wav:
            vad_stats = analyze_acoustic_vad(wav_path)
            loop = asyncio.get_running_loop()
            fw_segments, fw_engine = await loop.run_in_executor(
                _asr_executor,
                _run_faster_whisper_sync,
                wav_path,
                language,
                pipeline_mode,
                domain_glossary,
                model_size_override,
            )
            if fw_segments:
                segments = fw_segments
                engine_used = fw_engine
            # Tự động giải phóng model Whisper khỏi VRAM GPU 4GB sau khi gỡ băng bài giảng dài (> 30s) để nhường trọn bộ nhớ cho Phòng thi CV
            if float(vad_stats.get("durationSec") or 0.0) >= 30.0:
                with _whisper_lock:
                    cuda_keys = [k for k in list(_whisper_cache.keys()) if k[1] == "cuda"]
                    for ck in cuda_keys:
                        _whisper_cache.pop(ck, None)
                    if cuda_keys:
                        gc.collect()

        # Tier 2A: Companion `.vtt` file alongside lecture video
        if not segments and resolved_path is not None:
            companion_vtt = resolved_path.with_suffix(".vtt")
            if companion_vtt.exists():
                segments = parse_webvtt_file(companion_vtt)
                if segments:
                    engine_used = "ACOUSTIC_VAD_PLUS_ALIGNED_VTT"

        # Tier 2B: Gemini Multimodal Audio API (when audio <= 12 MB and API key configured)
        audio_attempt_plan = build_gemini_attempt_plan(domain="media", max_attempts=2)
        if (
            not segments
            and has_wav
            and audio_attempt_plan
            and wav_path.stat().st_size <= 12 * 1024 * 1024
        ):
            audio_b64 = base64.b64encode(wav_path.read_bytes()).decode("ascii")
            client = get_http_client()
            for api_key, model_name in audio_attempt_plan:
                try:
                    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent"
                    res = await client.post(
                        url,
                        headers={"x-goog-api-key": api_key},
                        json={
                            "contents": [
                                {
                                    "role": "user",
                                    "parts": [
                                        {"inlineData": {"mimeType": "audio/wav", "data": audio_b64}},
                                        {
                                            "text": (
                                                f"Hãy gỡ băng chính xác đoạn âm thanh bài giảng tiếng '{language}' này. "
                                                f"Lưu ý các thuật ngữ chuyên ngành: {domain_glossary or DEFAULT_EDUTECH_ASR_GLOSSARY}. "
                                                "Trả về từng câu trên một dòng, không thêm bình luận ngoài lề."
                                            )
                                        },
                                    ],
                                }
                            ],
                            "generationConfig": {"temperature": 0.1, "maxOutputTokens": 1500},
                        },
                        timeout=20.0,
                    )
                    if res.status_code in (400, 403, 404, 429, 503):
                        mark_key_model_cooldown(api_key, model_name, res.status_code, res.text[:200])
                        continue
                    res.raise_for_status()
                    parts = ((res.json().get("candidates") or [{}])[0].get("content") or {}).get("parts") or []
                    transcript_text = "".join(
                        str(p.get("text") or "") for p in parts if not p.get("thought")
                    ).strip()
                    if transcript_text:
                        transcript_hint = transcript_text
                        engine_used = "GEMINI_MULTIMODAL_AUDIO_ASR"
                        break
                except Exception as exc:
                    logger.warning(
                        "Gemini Audio ASR fallback candidate failed",
                        key_mask=mask_api_key(api_key),
                        model=model_name,
                        error=str(exc),
                    )

    # Tier 3: Align `transcript_hint` sentences onto VAD voiced intervals
    if not segments and transcript_hint:
        sentences = [
            s.strip()
            for s in re.split(r"(?<=[.!?;\n])\s+", transcript_hint.strip())
            if len(s.strip()) >= 3
        ]
        intervals = vad_stats.get("voicedIntervals") or []
        total_dur = float(vad_stats.get("durationSec") or max(30.0, len(sentences) * 8.0))
        step = total_dur / max(1, len(sentences))
        for i, sent in enumerate(sentences):
            if i < len(intervals):
                st, en = float(intervals[i][0]), float(intervals[i][1])
            else:
                st = round(i * step, 2)
                en = round((i + 1) * step, 2)
            segments.append(
                {
                    "startSec": st,
                    "endSec": max(round(st + 1.0, 2), en),
                    "text": sent,
                    "confidence": 0.90,
                }
            )

    full_text = " ".join(s["text"] for s in segments).strip()
    return {
        "engine": engine_used,
        "language": language,
        "vad": vad_stats,
        "segments": segments,
        "fullText": full_text,
        "vtt": build_webvtt_from_segments(segments),
    }
