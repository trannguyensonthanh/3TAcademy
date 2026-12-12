"""Quản lý cấu hình tập trung (Environment & Settings) cho AI Service.

Vai trò trong kiến trúc 3 tầng (Frontend `apps/web` <-> Backend `apps/api` <-> AI Service `apps/ai-service`):
- Nạp tập trung toàn bộ biến môi trường của AI Service (PostgreSQL DSN, Redis URL, Internal API Key,
  Gemini API Key, vLLM endpoint, Langfuse keys, cùng cấu hình phần cứng & tên model linh hoạt)
  theo thứ tự ưu tiên từ monorepo root đến thư mục service.
- Cho phép chuyển đổi thiết bị thực thi (`AI_DEVICE=auto|cuda|cpu`) và nâng/hạ cấp từng model
  (`PROCTOR_YOLO_MODEL`, `PROCTOR_INPUT_SIZE`, `WHISPER_MODEL_SIZE`, `WHISPER_VI_MODEL`, `EMBEDDING_MODEL_NAME`, `RERANKER_MODEL_NAME`)
  hoàn toàn qua biến môi trường mà không cần sửa mã nguồn nghiệp vụ.

Liên kết chéo (Cross-layer):
- Được import bởi hầu hết các module trong `apps/ai-service/src/` (`main.py`, `core/db.py`, `core/security.py`,
  `core/llm_gateway.py`, `core/model_registry.py`, `core/observability.py`, `worker/tasks.py`).
- Giá trị `INTERNAL_API_KEY` phải khớp tuyệt đối với `INTERNAL_API_KEY` trong `apps/api/src/config/env.ts`
  để Backend Express gọi được sang AI Service.
"""

import os
from pathlib import Path
import re
import threading
from typing import Any

# Xác định đường dẫn gốc của ai-service và gốc toàn bộ monorepo để dò tìm file `.env` đa cấp.
SERVICE_ROOT = Path(__file__).resolve().parents[2]
_PARENTS = Path(__file__).resolve().parents
MONOREPO_ROOT = _PARENTS[4] if len(_PARENTS) > 4 else SERVICE_ROOT
ENV_FILE_CANDIDATES = (
    str(MONOREPO_ROOT / ".env"),
    str(MONOREPO_ROOT / "apps" / "api" / ".env"),
    str(SERVICE_ROOT / ".env"),
    ".env",
)

# Các model cũ đã ngừng cấp trên Google Generative Language REST API v1beta (2.0/2.5)
# hoặc model suy luận chậm mặc định được ánh xạ sang dòng Flash-Lite 3.x độ trễ thấp (~1.2s, 15 RPM / 500 RPD mỗi GCP Project).
LEGACY_INVALID_GEMINI_MODELS = frozenset(
    {
        "gemini-2.0-flash",
        "gemini-2.0-flash-lite",
        "gemini-2.5-flash",
        "gemini-2.5-flash-lite",
        "gemini-3.5-flash",
    }
)
DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite"
GEMINI_FAST_LITE_MODELS = (
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
)
GEMINI_FALLBACK_MODELS = (
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
    "gemini-3.8-flash",
)
DEFAULT_GROQ_MODEL = "qwen/qwen3.8-27b"
GROQ_FALLBACK_MODELS = (
    "qwen/qwen3.8-27b",
    "openai/gpt-oss-120b",
)

_rr_lock = threading.Lock()
_rr_counters: dict[str, int] = {}


def resolve_gemini_model_name(raw_model: str | None) -> str:
    """Chuẩn hóa tên model Gemini hợp lệ, ưu tiên dòng Flash-Lite 3.x phản hồi nhanh (~1.2s - 1.7s)."""
    cleaned = (raw_model or "").strip()
    if not cleaned or cleaned in LEGACY_INVALID_GEMINI_MODELS:
        return DEFAULT_GEMINI_MODEL
    return cleaned


def is_valid_gemini_key(raw_key: str | None) -> bool:
    """Kiểm tra sơ bộ tính hợp lệ của một khóa Gemini API (hoặc danh sách khóa phân tách dấu phẩy)."""
    raw = (raw_key or "").strip()
    if not raw:
        return False
    first_token = re.split(r"[,;\s]+", raw)[0].strip().strip('"').strip("'")
    if len(first_token) < 16:
        return False
    lowered = first_token.lower()
    if lowered.startswith(("your_", "your-", "placeholder", "change_me", "xxx")):
        return False
    return True


def parse_gemini_key_list(raw_value: str | None) -> list[str]:
    """Tách chuỗi khóa Gemini (hỗ trợ 1 hoặc nhiều khóa phân tách bởi dấu phẩy/chấm phẩy) và khử trùng lặp."""
    if not raw_value:
        return []
    out: list[str] = []
    for token in re.split(r"[,;\s]+", str(raw_value)):
        cleaned = token.strip().strip('"').strip("'")
        if is_valid_gemini_key(cleaned) and cleaned not in out:
            out.append(cleaned)
    return out


def is_valid_groq_key(raw_key: str | None) -> bool:
    """Kiểm tra tính hợp lệ của khóa Groq LPU API (`gsk_...`)."""
    key = (raw_key or "").strip().strip('"').strip("'")
    if len(key) < 20:
        return False
    lowered = key.lower()
    if lowered.startswith(("your_", "your-", "placeholder", "change_me", "xxx")):
        return False
    return True


def mask_api_key(raw_key: str | None) -> str:
    """Che mặt nạ khóa API an toàn để ghi nhận chẩn đoán mà không bao giờ lộ chuỗi bí mật."""
    key = (raw_key or "").strip()
    if len(key) < 14:
        return ""
    return f"{key[:8]}...{key[-5:]}"


try:
    from pydantic import Field
    from pydantic_settings import BaseSettings, SettingsConfigDict

    class Settings(BaseSettings):
        """Lớp cấu hình chuẩn sử dụng Pydantic BaseSettings để đọc & xác thực biến môi trường."""

        model_config = SettingsConfigDict(
            env_file=ENV_FILE_CANDIDATES,
            env_file_encoding="utf-8",
            extra="ignore",
        )

        ENV: str = Field(default="development")
        PORT: int = Field(default=8000)
        DATABASE_URL: str = Field(
            default="postgresql://edutech_user:edutech_secret_2026@localhost:54320/edutech_db"
        )
        REDIS_URL: str = Field(default="redis://localhost:6379")
        INTERNAL_API_KEY: str = Field(
            default="internal_shared_secret_2026", min_length=16
        )
        GEMINI_API_KEY: str = Field(default="")
        GEMINI_API_KEY_RAG: str = Field(default="")
        GEMINI_API_KEY_ADVISOR: str = Field(default="")
        GEMINI_API_KEY_CAREER: str = Field(default="")
        GEMINI_API_KEY_PROCTOR: str = Field(default="")
        GEMINI_API_KEYS_POOL: str = Field(default="")
        GEMINI_MODEL: str = Field(default=DEFAULT_GEMINI_MODEL)
        GROQ_API_KEY: str = Field(default="")
        GROQ_MODEL: str = Field(default=DEFAULT_GROQ_MODEL)
        LLM_CACHE_TTL_SECONDS: int = Field(default=600, ge=0, le=86400)
        LLM_CACHE_MAX_ENTRIES: int = Field(default=256, ge=16, le=4096)
        VLLM_API_BASE: str = Field(default="http://localhost:8001/v1")
        VLLM_API_KEY: str = Field(default="")
        VLLM_MODEL: str = Field(default="Qwen/Qwen2.5-7B-Instruct")
        LANGFUSE_PUBLIC_KEY: str = Field(default="")
        LANGFUSE_SECRET_KEY: str = Field(default="")
        LANGFUSE_HOST: str = Field(default="https://cloud.langfuse.com")

        # Cấu hình phần cứng & lựa chọn mô hình linh hoạt (đổi GPU/CPU hoặc nâng đời model qua .env)
        AI_DEVICE: str = Field(default="auto")  # "auto" | "cuda" | "cpu"
        PROCTOR_YOLO_MODEL: str = Field(default="auto")  # "auto" | "yolo11m.onnx" | "yolo11s.onnx" | "yolov8n.onnx"
        PROCTOR_INPUT_SIZE: int = Field(default=640, ge=160, le=1280)
        WHISPER_MODEL_SIZE: str = Field(default="auto")  # "auto" | "base" | "small" | "large-v3-turbo"
        # Repo HF CTranslate2 chuyên biệt tiếng Việt (ví dụ "qbsmlabs/PhoWhisper-small"), dùng thay Whisper đa ngôn ngữ
        # khi `language == "vi"`. Để trống thì giữ Whisper đa ngôn ngữ như cũ (không có nâng cấp nào xảy ra ngầm).
        WHISPER_VI_MODEL: str = Field(default="")
        EMBEDDING_MODEL_NAME: str = Field(
            default="intfloat/multilingual-e5-large"
        )
        RERANKER_MODEL_NAME: str = Field(default="Xenova/ms-marco-MiniLM-L-6-v2")

    settings = Settings()
    settings.GEMINI_MODEL = resolve_gemini_model_name(settings.GEMINI_MODEL)

except ImportError:
    def _load_dotenv_fallback() -> None:
        """Đọc thủ công các file `.env` ứng viên và nạp vào `os.environ` nếu biến chưa tồn tại."""
        for cand_str in ENV_FILE_CANDIDATES:
            candidate = Path(cand_str)
            if candidate.exists():
                for line in candidate.read_text(encoding="utf-8", errors="ignore").splitlines():
                    ln = line.strip()
                    if ln and not ln.startswith("#") and "=" in ln:
                        k, v = ln.split("=", 1)
                        val = v.strip().strip('"').strip("'")
                        if val:
                            os.environ.setdefault(k.strip(), val)

    _load_dotenv_fallback()

    class _FallbackSettings:
        """Bản sao giao diện của `Settings` đọc trực tiếp từ `os.environ` khi thiếu Pydantic."""

        ENV: str = os.environ.get("ENV", "development")
        PORT: int = int(os.environ.get("PORT", "8000"))
        DATABASE_URL: str = os.environ.get(
            "DATABASE_URL",
            "postgresql://edutech_user:edutech_secret_2026@localhost:54320/edutech_db",
        )
        REDIS_URL: str = os.environ.get("REDIS_URL", "redis://localhost:6379")
        INTERNAL_API_KEY: str = os.environ.get("INTERNAL_API_KEY", "internal_shared_secret_2026")
        GEMINI_API_KEY: str = os.environ.get("GEMINI_API_KEY", "")
        GEMINI_API_KEY_RAG: str = os.environ.get("GEMINI_API_KEY_RAG", "")
        GEMINI_API_KEY_ADVISOR: str = os.environ.get("GEMINI_API_KEY_ADVISOR", "")
        GEMINI_API_KEY_CAREER: str = os.environ.get("GEMINI_API_KEY_CAREER", "")
        GEMINI_API_KEY_PROCTOR: str = os.environ.get("GEMINI_API_KEY_PROCTOR", "")
        GEMINI_API_KEYS_POOL: str = os.environ.get("GEMINI_API_KEYS_POOL", "")
        GEMINI_MODEL: str = resolve_gemini_model_name(os.environ.get("GEMINI_MODEL"))
        GROQ_API_KEY: str = os.environ.get("GROQ_API_KEY", "")
        GROQ_MODEL: str = os.environ.get("GROQ_MODEL", DEFAULT_GROQ_MODEL)
        LLM_CACHE_TTL_SECONDS: int = int(os.environ.get("LLM_CACHE_TTL_SECONDS", "600"))
        LLM_CACHE_MAX_ENTRIES: int = int(os.environ.get("LLM_CACHE_MAX_ENTRIES", "256"))
        VLLM_API_BASE: str = os.environ.get("VLLM_API_BASE", "http://localhost:8001/v1")
        VLLM_API_KEY: str = os.environ.get("VLLM_API_KEY", "")
        VLLM_MODEL: str = os.environ.get("VLLM_MODEL", "Qwen/Qwen2.5-7B-Instruct")
        LANGFUSE_PUBLIC_KEY: str = os.environ.get("LANGFUSE_PUBLIC_KEY", "")
        LANGFUSE_SECRET_KEY: str = os.environ.get("LANGFUSE_SECRET_KEY", "")
        LANGFUSE_HOST: str = os.environ.get("LANGFUSE_HOST", "https://cloud.langfuse.com")

        AI_DEVICE: str = os.environ.get("AI_DEVICE", "auto")
        PROCTOR_YOLO_MODEL: str = os.environ.get("PROCTOR_YOLO_MODEL", "auto")
        PROCTOR_INPUT_SIZE: int = int(os.environ.get("PROCTOR_INPUT_SIZE", "640"))
        WHISPER_MODEL_SIZE: str = os.environ.get("WHISPER_MODEL_SIZE", "auto")
        WHISPER_VI_MODEL: str = os.environ.get("WHISPER_VI_MODEL", "")
        EMBEDDING_MODEL_NAME: str = os.environ.get(
            "EMBEDDING_MODEL_NAME",
            "intfloat/multilingual-e5-large",
        )
        RERANKER_MODEL_NAME: str = os.environ.get(
            "RERANKER_MODEL_NAME",
            "Xenova/ms-marco-MiniLM-L-6-v2",
        )

    settings = _FallbackSettings()  # type: ignore[assignment]


def reset_domain_rr_counters() -> None:
    """Đặt lại bộ đếm xoay vòng Round-Robin (hữu ích khi kiểm thử đơn vị tất định)."""
    with _rr_lock:
        _rr_counters.clear()


def _collect_all_unique_gemini_keys() -> list[str]:
    """Thu thập danh sách khử trùng lặp tất cả khóa Gemini hợp lệ từ bể chung và các phân hệ."""
    merged: list[str] = []
    for raw_source in (
        getattr(settings, "GEMINI_API_KEYS_POOL", ""),
        getattr(settings, "GEMINI_API_KEY", ""),
        getattr(settings, "GEMINI_API_KEY_RAG", ""),
        getattr(settings, "GEMINI_API_KEY_ADVISOR", ""),
        getattr(settings, "GEMINI_API_KEY_CAREER", ""),
        getattr(settings, "GEMINI_API_KEY_PROCTOR", ""),
    ):
        for k in parse_gemini_key_list(raw_source):
            if k not in merged:
                merged.append(k)
    return merged


def resolve_domain_gemini_key_candidates(
    domain: str = "default",
    advance_rr: bool = True,
) -> list[str]:
    """Trả về danh sách khóa Gemini ưu tiên theo miền (xoay vòng Round-Robin) kèm dự phòng chéo toàn bể (`Mutual Cross-Pool`)."""
    dom = (domain or "default").strip().lower()
    advisor_raw = getattr(settings, "GEMINI_API_KEY_ADVISOR", "") or getattr(
        settings, "GEMINI_API_KEY_RAG", ""
    )
    domain_bucket_map: dict[str, tuple[str, str]] = {
        "rag": ("tutor_rag", getattr(settings, "GEMINI_API_KEY_RAG", "")),
        "tutor": ("tutor_rag", getattr(settings, "GEMINI_API_KEY_RAG", "")),
        "advisor": ("advisor", advisor_raw),
        "career": ("career", getattr(settings, "GEMINI_API_KEY_CAREER", "")),
        "proctor": ("proctor_ops", getattr(settings, "GEMINI_API_KEY_PROCTOR", "")),
        "proctoring": ("proctor_ops", getattr(settings, "GEMINI_API_KEY_PROCTOR", "")),
        "grading": ("proctor_ops", getattr(settings, "GEMINI_API_KEY_PROCTOR", "")),
        "quiz": ("proctor_ops", getattr(settings, "GEMINI_API_KEY_PROCTOR", "")),
        "media": ("proctor_ops", getattr(settings, "GEMINI_API_KEY_PROCTOR", "")),
    }

    bucket, specific_raw = domain_bucket_map.get(dom, ("default", ""))
    primary_keys = parse_gemini_key_list(specific_raw)
    ordered_candidates: list[str] = []

    if primary_keys:
        if len(primary_keys) > 1:
            with _rr_lock:
                cur_idx = _rr_counters.get(bucket, 0)
                if advance_rr:
                    _rr_counters[bucket] = cur_idx + 1
            offset = cur_idx % len(primary_keys)
            primary_keys = primary_keys[offset:] + primary_keys[:offset]
        ordered_candidates.extend(primary_keys)
    else:
        default_keys = parse_gemini_key_list(getattr(settings, "GEMINI_API_KEY", ""))
        if len(default_keys) > 1 and advance_rr:
            with _rr_lock:
                cur_idx = _rr_counters.get("default", 0)
                _rr_counters["default"] = cur_idx + 1
            offset = cur_idx % len(default_keys)
            default_keys = default_keys[offset:] + default_keys[:offset]
        ordered_candidates.extend(default_keys)

    # Bổ sung các khóa còn lại trong bể chung để tự động mượn chéo khi phân hệ chính chạm trần RPM/RPD
    all_pool_keys = _collect_all_unique_gemini_keys()
    if len(all_pool_keys) > 1:
        with _rr_lock:
            pool_offset = _rr_counters.get(f"pool:{bucket}", 0)
            if advance_rr:
                _rr_counters[f"pool:{bucket}"] = pool_offset + 1
        rot = pool_offset % len(all_pool_keys)
        all_pool_keys = all_pool_keys[rot:] + all_pool_keys[:rot]

    for k in all_pool_keys:
        if k not in ordered_candidates:
            ordered_candidates.append(k)

    return ordered_candidates


def resolve_domain_gemini_key(domain: str = "default") -> str:
    """Trả về khóa Gemini API ưu tiên đầu tiên của phân hệ (hỗ trợ xoay vòng Round-Robin & fallback `GEMINI_API_KEY`)."""
    cands = resolve_domain_gemini_key_candidates(domain=domain, advance_rr=True)
    return cands[0] if cands else ""


def get_gemini_domain_key_status() -> dict[str, Any]:
    """Trả về bản đồ trạng thái sẵn sàng của bể khóa Gemini & Groq theo từng miền mà không làm lộ chuỗi bí mật."""
    all_keys = _collect_all_unique_gemini_keys()
    rag_keys = parse_gemini_key_list(getattr(settings, "GEMINI_API_KEY_RAG", ""))
    advisor_keys = parse_gemini_key_list(getattr(settings, "GEMINI_API_KEY_ADVISOR", ""))
    career_keys = parse_gemini_key_list(getattr(settings, "GEMINI_API_KEY_CAREER", ""))
    proctor_keys = parse_gemini_key_list(getattr(settings, "GEMINI_API_KEY_PROCTOR", ""))
    return {
        "default": bool(parse_gemini_key_list(getattr(settings, "GEMINI_API_KEY", ""))),
        "rag": bool(resolve_domain_gemini_key_candidates("rag", advance_rr=False)),
        "advisor": bool(resolve_domain_gemini_key_candidates("advisor", advance_rr=False)),
        "career": bool(resolve_domain_gemini_key_candidates("career", advance_rr=False)),
        "proctor": bool(resolve_domain_gemini_key_candidates("proctor", advance_rr=False)),
        "isolatedRagKey": bool(rag_keys),
        "isolatedAdvisorKey": bool(advisor_keys),
        "isolatedCareerKey": bool(career_keys),
        "isolatedProctorKey": bool(proctor_keys),
        "poolSize": len(all_keys),
        "groqConfigured": is_valid_groq_key(getattr(settings, "GROQ_API_KEY", "")),
        "domainPrimaryCounts": {
            "tutor_rag": len(rag_keys),
            "advisor": len(advisor_keys) or len(rag_keys),
            "career": len(career_keys),
            "proctor_ops": len(proctor_keys),
        },
    }


def has_any_valid_gemini_key() -> bool:
    """Kiểm tra hệ thống có ít nhất một khóa Gemini hoặc Groq hợp lệ hay không."""
    st = get_gemini_domain_key_status()
    return bool(
        st["default"]
        or st["rag"]
        or st["career"]
        or st["proctor"]
        or st["groqConfigured"]
    )
