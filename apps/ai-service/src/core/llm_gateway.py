"""Cổng gọi Mô hình Ngôn ngữ Lớn (LLM Gateway) có cơ chế Fallback đa tầng và Circuit Breaker.

Vai trò trong kiến trúc 3 tầng (Frontend `apps/web` <-> Backend `apps/api` <-> AI Service `apps/ai-service`):
- Là điểm truy cập duy nhất từ toàn bộ AI Service tới các mô hình LLM (Self-hosted vLLM, Cloud Gemini REST API và Groq LPU).
- Hạ tầng prod (`docker-compose.prod.yml`): vLLM chạy trên GPU0 một máy chủ riêng (model `Qwen3.6-35B-A3B-AWQ-4bit`),
  tách biệt hoàn toàn với GPU1 của `ai-service` (Whisper/YOLO) -> không tranh VRAM, đủ mạnh và ổn định để làm tầng CHÍNH.
- Hiện thực chiến lược chịu lỗi (High Availability) theo chuỗi fallback tuần tự 3 tầng, áp dụng cho CẢ văn bản tự do
  (`generate_text`) VÀ JSON có cấu trúc (`generate_structured_json`):
  `vLLM self-hosted (VLLM_API_BASE/VLLM_MODEL, tầng chính) -> GEMINI_MODEL (cấu hình người dùng) -> gemini-3.5-flash-lite`
  `-> gemini-3.1-flash-lite -> gemini-3.8-flash -> Groq (qwen/gpt-oss, tầng dự phòng cuối)`.
  `generate_multimodal_json` (PDF/ảnh scan) KHÔNG có tầng dự phòng vLLM: `VLLM_MODEL` hiện tại không phải model đa
  phương thức (vision), nên chỉ dùng Gemini Multimodal; lỗi được bắt ở tầng gọi (`career_ai.py`) và rơi về trích xuất văn bản thuần.
- Tích hợp cơ chế Circuit Breaker (cooldown 60 giây cho vLLM khi bị lỗi) và dùng chung `httpx.AsyncClient`
  (HTTP keep-alive pool) để gọi bất đồng bộ không chặn event loop của FastAPI.

Liên kết chéo (Cross-layer):
- Được gọi bởi `src/rag/agent_graph.py`, `src/api/routes/grading_ai.py`, `src/api/routes/career_ai.py`.
- Đóng client trong `lifespan()` tại `src/main.py` (`close_http_client()`).
- Đọc `GEMINI_API_KEY`, `GEMINI_MODEL`, `VLLM_API_BASE`, `VLLM_API_KEY` từ `src/core/config.py`.
"""

from collections import OrderedDict
import base64
import copy
import hashlib
import json
import re
import threading
import time
from typing import Any, Dict, List, Optional, Tuple
import httpx
from .config import (
    GEMINI_FALLBACK_MODELS,
    GEMINI_FAST_LITE_MODELS,
    GROQ_FALLBACK_MODELS,
    is_valid_gemini_key,
    is_valid_groq_key,
    mask_api_key,
    resolve_domain_gemini_key_candidates,
    resolve_gemini_model_name,
    settings,
)
from .logging import logger

# Biến toàn cục lưu giữ HTTP client tái sử dụng kết nối TCP/TLS, mốc cooldown theo (key, model) và bộ đệm TTL LRU trong RAM.
http_client: httpx.AsyncClient | None = None
vllm_cooldown_until: float = 0.0
_cache_lock = threading.Lock()
_llm_response_cache: "OrderedDict[str, Tuple[float, Any]]" = OrderedDict()
_cache_hits: int = 0
_cache_misses: int = 0

_cooldown_lock = threading.Lock()
_provider_cooldown_until: Dict[str, float] = {}
_failover_events: int = 0
_groq_fallback_hits: int = 0


def _key_fingerprint(api_key: str) -> str:
    return hashlib.sha256((api_key or "").encode("utf-8", errors="ignore")).hexdigest()[:12]


def mark_key_model_cooldown(
    api_key: str,
    model_name: str,
    status_code: int,
    err_text: str = "",
) -> None:
    """Đánh dấu tạm nghỉ (Circuit-Breaker Cooldown) cho cặp `(key, model)` khi chạm trần RPM/RPD hoặc lỗi khóa."""
    global _failover_events
    if not api_key:
        return
    fp = _key_fingerprint(api_key)
    now = time.monotonic()
    err_low = err_text.lower() if isinstance(err_text, str) else ""

    if status_code == 429:
        if "perday" in err_low or "per_day" in err_low or "generaterequestsperday" in err_low:
            dur = 1800.0
        else:
            dur = 62.0
        target_tokens = [f"gemini:{fp}:{model_name}"]
    elif status_code == 503:
        dur = 20.0
        target_tokens = [f"gemini:{fp}:{model_name}"]
    elif status_code == 404:
        dur = 3600.0
        target_tokens = [f"gemini_model:{model_name}"]
    elif status_code in (400, 403) and (
        status_code == 403
        or "api_key_invalid" in err_low
        or "permission_denied" in err_low
        or "expired" in err_low
    ):
        dur = 1800.0
        target_tokens = [f"gemini_key:{fp}"]
    else:
        return

    with _cooldown_lock:
        _failover_events += 1
        until = now + dur
        for tok in target_tokens:
            prev = _provider_cooldown_until.get(tok, 0.0)
            if until > prev:
                _provider_cooldown_until[tok] = until


def is_key_model_available(api_key: str, model_name: str) -> bool:
    """Kiểm tra cặp `(key, model)` hiện không nằm trong thời gian tạm nghỉ Cooldown."""
    if not is_valid_gemini_key(api_key):
        return False
    fp = _key_fingerprint(api_key)
    now = time.monotonic()
    with _cooldown_lock:
        for tok in (
            f"gemini_key:{fp}",
            f"gemini_model:{model_name}",
            f"gemini:{fp}:{model_name}",
        ):
            exp = _provider_cooldown_until.get(tok)
            if exp is not None:
                if now < exp:
                    return False
                _provider_cooldown_until.pop(tok, None)
    return True


def build_gemini_attempt_plan(
    domain: str = "default",
    max_attempts: int = 4,
) -> List[Tuple[str, str]]:
    """Lập lịch thử nghiệm ưu tiên xoay khóa trước (`Key-First across Flash-Lite`), bảo vệ quota model RPD thấp (`3.8-flash`)."""
    candidate_keys = resolve_domain_gemini_key_candidates(domain=domain, advance_rr=True)
    if not candidate_keys:
        return []

    user_model = resolve_gemini_model_name(settings.GEMINI_MODEL)
    lite_tier: List[str] = []
    if user_model in GEMINI_FAST_LITE_MODELS or "lite" in user_model.lower():
        lite_tier.append(user_model)
    for m in GEMINI_FAST_LITE_MODELS:
        if m not in lite_tier:
            lite_tier.append(m)

    heavy_tier: List[str] = []
    if user_model not in lite_tier:
        heavy_tier.append(user_model)
    for m in GEMINI_FALLBACK_MODELS:
        if m not in lite_tier and m not in heavy_tier:
            heavy_tier.append(m)

    plan: List[Tuple[str, str]] = []
    # Ưu tiên duyệt ngang qua toàn bộ khóa khỏe trên dòng Flash-Lite (15 RPM / 500 RPD mỗi Project) trước
    for model_name in lite_tier:
        for key in candidate_keys:
            if is_key_model_available(key, model_name):
                pair = (key, model_name)
                if pair not in plan:
                    plan.append(pair)
                    if len(plan) >= max_attempts:
                        return plan

    # Dự phòng tầng sâu trên dòng non-lite (ví dụ gemini-3.8-flash: 5 RPM / 20 RPD)
    for model_name in heavy_tier:
        for key in candidate_keys:
            if is_key_model_available(key, model_name):
                pair = (key, model_name)
                if pair not in plan:
                    plan.append(pair)
                    if len(plan) >= max_attempts:
                        return plan

    return plan


def _resolve_groq_models() -> List[str]:
    primary = (getattr(settings, "GROQ_MODEL", "") or "").strip()
    models: List[str] = []
    if primary:
        models.append(primary)
    for m in GROQ_FALLBACK_MODELS:
        if m not in models:
            models.append(m)
    return models


def _strip_reasoning_tags(raw_text: str) -> str:
    return re.sub(r"<think>[\s\S]*?</think>", "", raw_text or "", flags=re.IGNORECASE).strip()


def _apply_fast_thinking_config(model_name: str, gen_cfg: Dict[str, Any]) -> Dict[str, Any]:
    """Tắt ngân sách suy luận ẩn mặc định trên các dòng Gemini 3.x non-lite để giữ độ trễ < 2.5s."""
    m_low = (model_name or "").lower()
    if m_low.startswith("gemini-3") and "lite" not in m_low:
        return {**gen_cfg, "thinkingConfig": {"thinkingBudget": 0}}
    return gen_cfg


def _is_usable_vllm_base(vllm_base: str | None) -> bool:
    base = (vllm_base or "").strip()
    if not base:
        return False
    placeholder_bases = {
        "http://localhost:8001/v1",
        "http://vllm:8000/v1",
        "http://vllm-server:8000/v1",
    }
    vllm_key = (getattr(settings, "VLLM_API_KEY", "") or "").strip()
    if base in placeholder_bases and vllm_key in ("", "vllm_internal_token"):
        return False
    return True


def _build_llm_cache_key(
    mode: str,
    domain: str,
    model_name: str,
    temperature: float,
    system_instruction: str,
    prompt: str,
) -> str:
    raw = f"{mode}|{domain.strip().lower()}|{model_name}|{temperature:.3f}|{system_instruction}|{prompt}"
    return hashlib.sha256(raw.encode("utf-8", errors="ignore")).hexdigest()


def _cache_get(cache_key: str) -> Any | None:
    global _cache_hits, _cache_misses
    ttl = int(getattr(settings, "LLM_CACHE_TTL_SECONDS", 600) or 0)
    if ttl <= 0:
        return None
    now = time.monotonic()
    with _cache_lock:
        entry = _llm_response_cache.get(cache_key)
        if entry is None:
            _cache_misses += 1
            return None
        expires_at, payload = entry
        if now > expires_at:
            _llm_response_cache.pop(cache_key, None)
            _cache_misses += 1
            return None
        _llm_response_cache.move_to_end(cache_key)
        _cache_hits += 1
        return copy.deepcopy(payload)


def _cache_set(cache_key: str, payload: Any) -> None:
    ttl = int(getattr(settings, "LLM_CACHE_TTL_SECONDS", 600) or 0)
    max_entries = max(16, int(getattr(settings, "LLM_CACHE_MAX_ENTRIES", 256) or 256))
    if ttl <= 0:
        return
    expires_at = time.monotonic() + float(ttl)
    with _cache_lock:
        _llm_response_cache[cache_key] = (expires_at, copy.deepcopy(payload))
        _llm_response_cache.move_to_end(cache_key)
        while len(_llm_response_cache) > max_entries:
            _llm_response_cache.popitem(last=False)


def get_http_client() -> httpx.AsyncClient:
    """Khởi tạo lười (lazy init) và trả về `httpx.AsyncClient` dùng chung cho toàn tiến trình.

    Mục tiêu:
        Tái sử dụng connection pool (HTTP/1.1 Keep-Alive) giúp giảm độ trễ TLS handshake khi gọi Gemini/vLLM liên tục.
    Liên kết luồng (Cross-layer):
        Được gọi nội bộ trong `LLMGateway.generate_text()`.
    Đầu vào / Đầu ra:
        - Input: Không có.
        - Output: Instance `httpx.AsyncClient` với timeout mặc định 20 giây.
    """
    global http_client
    if http_client is None:
        http_client = httpx.AsyncClient(timeout=20.0)
    return http_client


async def close_http_client() -> None:
    """Đóng sạch `httpx.AsyncClient` khi tắt ứng dụng FastAPI để giải phóng socket.

    Mục tiêu:
        Tránh cảnh báo rò rỉ tài nguyên mạng khi Uvicorn shutdown.
    Liên kết luồng (Cross-layer):
        Được gọi trong khối shutdown của `lifespan()` tại `src/main.py`.
    """
    global http_client
    if http_client is not None:
        await http_client.aclose()
        http_client = None


class LLMGateway:
    """Lớp cổng điều phối gọi LLM bất đồng bộ hỗ trợ Multi-Key Round-Robin, Cooldown chéo bể, TTL Cache và Groq Fallback."""

    @staticmethod
    def clear_cache() -> None:
        """Xóa toàn bộ bộ nhớ đệm phản hồi LLM và trạng thái Cooldown trong RAM (dùng cho kiểm thử hoặc làm mới nóng)."""
        global _cache_hits, _cache_misses, _failover_events, _groq_fallback_hits
        with _cache_lock:
            _llm_response_cache.clear()
            _cache_hits = 0
            _cache_misses = 0
        with _cooldown_lock:
            _provider_cooldown_until.clear()
            _failover_events = 0
            _groq_fallback_hits = 0

    @staticmethod
    def clear_cooldowns() -> None:
        """Xóa riêng bảng trạng thái tạm nghỉ Cooldown của các khóa/model."""
        with _cooldown_lock:
            _provider_cooldown_until.clear()

    @staticmethod
    def get_cache_stats() -> Dict[str, int]:
        """Trả về thống kê hiệu quả bộ nhớ đệm LLM (`hits`, `misses`, `size`, `ttlSeconds`)."""
        with _cache_lock:
            return {
                "hits": _cache_hits,
                "misses": _cache_misses,
                "size": len(_llm_response_cache),
                "maxEntries": int(getattr(settings, "LLM_CACHE_MAX_ENTRIES", 256) or 256),
                "ttlSeconds": int(getattr(settings, "LLM_CACHE_TTL_SECONDS", 600) or 0),
            }

    @staticmethod
    def get_pool_health() -> Dict[str, Any]:
        """Trả về chẩn đoán sức khỏe bể khóa đa nhà cung cấp mà không tiết lộ bất kỳ khóa bí mật nào."""
        now = time.monotonic()
        with _cooldown_lock:
            expired = [k for k, exp in _provider_cooldown_until.items() if now >= exp]
            for k in expired:
                _provider_cooldown_until.pop(k, None)
            active_cooldowns = len(_provider_cooldown_until)
            failovers = _failover_events
            groq_hits = _groq_fallback_hits
        return {
            "activeCooldownEntries": active_cooldowns,
            "failoverEvents": failovers,
            "groqFallbackHits": groq_hits,
            "groqReady": is_valid_groq_key(getattr(settings, "GROQ_API_KEY", "")),
            "groqModels": _resolve_groq_models(),
            "vllmReady": _is_usable_vllm_base(settings.VLLM_API_BASE) and time.time() >= vllm_cooldown_until,
            "vllmBase": settings.VLLM_API_BASE,
            "vllmModel": settings.VLLM_MODEL,
        }

    @staticmethod
    async def _call_groq_text(
        prompt: str,
        system_instruction: str,
        temperature: float,
        max_tokens: int = 1400,
    ) -> Optional[str]:
        """Tầng dự phòng chéo nhà cung cấp siêu tốc qua Groq LPU (`qwen/qwen3.8-27b` -> `openai/gpt-oss-120b`)."""
        global _groq_fallback_hits
        groq_key = (getattr(settings, "GROQ_API_KEY", "") or "").strip()
        if not is_valid_groq_key(groq_key):
            return None

        client = get_http_client()
        now = time.monotonic()
        messages: List[Dict[str, str]] = []
        if system_instruction:
            messages.append({"role": "system", "content": system_instruction})
        messages.append({"role": "user", "content": prompt})

        for model_name in _resolve_groq_models():
            tok = f"groq:{model_name}"
            with _cooldown_lock:
                exp = _provider_cooldown_until.get(tok)
                if exp is not None and now < exp:
                    continue

            try:
                res = await client.post(
                    "https://api.groq.com/openai/v1/chat/completions",
                    headers={
                        "Authorization": f"Bearer {groq_key}",
                        "Content-Type": "application/json",
                    },
                    json={
                        "model": model_name,
                        "messages": messages,
                        "temperature": temperature,
                        "max_tokens": max_tokens,
                    },
                    timeout=10.0,
                )
                if res.status_code in (429, 503):
                    with _cooldown_lock:
                        _provider_cooldown_until[tok] = time.monotonic() + (60.0 if res.status_code == 429 else 15.0)
                    continue
                res.raise_for_status()
                choices = res.json().get("choices") or []
                if choices:
                    raw_content = str((choices[0].get("message") or {}).get("content") or "")
                    cleaned = _strip_reasoning_tags(raw_content)
                    if cleaned:
                        with _cooldown_lock:
                            _groq_fallback_hits += 1
                        return cleaned
            except Exception as exc:
                logger.warning("Groq text fallback candidate failed", model=model_name, error=str(exc))

        return None

    @staticmethod
    async def _call_groq_structured_json(
        prompt: str,
        system_instruction: str,
        temperature: float,
        max_tokens: int = 2800,
    ) -> Optional[Dict[str, Any]]:
        """Tầng dự phòng chéo nhà cung cấp trả về JSON nghiêm ngặt (`json_object`) qua Groq LPU."""
        global _groq_fallback_hits
        groq_key = (getattr(settings, "GROQ_API_KEY", "") or "").strip()
        if not is_valid_groq_key(groq_key):
            return None

        client = get_http_client()
        now = time.monotonic()
        sys_msg = (system_instruction or "Respond strictly with a valid JSON object.").strip()
        if "json" not in sys_msg.lower() and "json" not in prompt.lower():
            sys_msg = f"{sys_msg}\nChỉ trả về đúng một đối tượng JSON hợp lệ (valid JSON object)."

        messages = [
            {"role": "system", "content": sys_msg},
            {"role": "user", "content": prompt},
        ]

        for model_name in _resolve_groq_models():
            tok = f"groq_json:{model_name}"
            with _cooldown_lock:
                exp = _provider_cooldown_until.get(tok)
                if exp is not None and now < exp:
                    continue

            try:
                res = await client.post(
                    "https://api.groq.com/openai/v1/chat/completions",
                    headers={
                        "Authorization": f"Bearer {groq_key}",
                        "Content-Type": "application/json",
                    },
                    json={
                        "model": model_name,
                        "messages": messages,
                        "temperature": temperature,
                        "max_tokens": min(max_tokens, 4096),
                        "response_format": {"type": "json_object"},
                    },
                    timeout=12.0,
                )
                if res.status_code in (429, 503):
                    with _cooldown_lock:
                        _provider_cooldown_until[tok] = time.monotonic() + (60.0 if res.status_code == 429 else 15.0)
                    continue
                res.raise_for_status()
                choices = res.json().get("choices") or []
                if choices:
                    raw_content = _strip_reasoning_tags(
                        str((choices[0].get("message") or {}).get("content") or "")
                    )
                    if raw_content:
                        cleaned = re.sub(
                            r"^```(?:json)?\s*|\s*```$", "", raw_content, flags=re.IGNORECASE
                        ).strip()
                        parsed = json.loads(cleaned)
                        if isinstance(parsed, dict):
                            with _cooldown_lock:
                                _groq_fallback_hits += 1
                            return parsed
            except Exception as exc:
                logger.warning("Groq structured JSON candidate failed", model=model_name, error=str(exc))

        return None

    @staticmethod
    async def _call_vllm_text(
        prompt: str,
        system_instruction: str,
        temperature: float,
    ) -> Optional[str]:
        """Tầng chính tự lưu trữ (self-hosted vLLM, GPU0 máy chủ riêng), không phụ thuộc Internet/hạn mức nhà cung cấp ngoài."""
        global vllm_cooldown_until
        if time.time() < vllm_cooldown_until or not _is_usable_vllm_base(settings.VLLM_API_BASE):
            return None
        client = get_http_client()
        try:
            headers = {}
            if settings.VLLM_API_KEY:
                headers["Authorization"] = f"Bearer {settings.VLLM_API_KEY}"
            res = await client.post(
                f"{settings.VLLM_API_BASE.rstrip('/')}/chat/completions",
                headers=headers,
                json={
                    "model": settings.VLLM_MODEL,
                    "messages": [
                        {"role": "system", "content": system_instruction},
                        {"role": "user", "content": prompt},
                    ],
                    "temperature": temperature,
                    # Tắt chế độ "thinking" của Qwen3: nếu không, model xả nguyên chuỗi suy luận tiếng Anh
                    # ("Here's a thinking process: 1. Analyze...") thẳng vào `content`, lộ ra cho người dùng cuối.
                    "chat_template_kwargs": {"enable_thinking": False},
                },
                timeout=25.0,
            )
            res.raise_for_status()
            data = res.json()
            raw_text = str(data["choices"][0]["message"]["content"])
            text_out = _strip_reasoning_tags(raw_text) or raw_text.strip()
            return text_out or None
        except Exception as e:
            vllm_cooldown_until = time.time() + 60.0
            logger.error("vLLM fallback call failed", error=str(e))
            return None

    @staticmethod
    async def _call_vllm_structured_json(
        prompt: str,
        system_instruction: str,
        temperature: float,
        max_tokens: int = 2800,
    ) -> Optional[Dict[str, Any]]:
        """Tầng chính JSON qua vLLM self-hosted (`response_format=json_object` khi server hỗ trợ Guided Decoding)."""
        global vllm_cooldown_until
        if time.time() < vllm_cooldown_until or not _is_usable_vllm_base(settings.VLLM_API_BASE):
            return None
        client = get_http_client()
        sys_msg = (system_instruction or "Respond strictly with a valid JSON object.").strip()
        if "json" not in sys_msg.lower() and "json" not in prompt.lower():
            sys_msg = f"{sys_msg}\nChỉ trả về đúng một đối tượng JSON hợp lệ (valid JSON object)."
        try:
            headers = {}
            if settings.VLLM_API_KEY:
                headers["Authorization"] = f"Bearer {settings.VLLM_API_KEY}"
            res = await client.post(
                f"{settings.VLLM_API_BASE.rstrip('/')}/chat/completions",
                headers=headers,
                json={
                    "model": settings.VLLM_MODEL,
                    "messages": [
                        {"role": "system", "content": sys_msg},
                        {"role": "user", "content": prompt},
                    ],
                    "temperature": temperature,
                    "max_tokens": min(max_tokens, 4096),
                    "response_format": {"type": "json_object"},
                    "chat_template_kwargs": {"enable_thinking": False},
                },
                timeout=30.0,
            )
            res.raise_for_status()
            data = res.json()
            raw_content = _strip_reasoning_tags(str(data["choices"][0]["message"]["content"])).strip()
            if not raw_content:
                return None
            cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw_content, flags=re.IGNORECASE).strip()
            parsed = json.loads(cleaned)
            return parsed if isinstance(parsed, dict) else None
        except Exception as e:
            vllm_cooldown_until = time.time() + 60.0
            logger.error("vLLM structured JSON fallback call failed", error=str(e))
            return None

    @staticmethod
    async def generate_text(
        prompt: str,
        system_instruction: str = "",
        temperature: float = 0.25,
        domain: str = "default",
        use_cache: bool = True,
    ) -> str:
        """Sinh văn bản qua vLLM self-hosted (GPU0 riêng, model chính) -> Gemini đa dự án -> Groq LPU."""
        global vllm_cooldown_until
        user_model = resolve_gemini_model_name(settings.GEMINI_MODEL)
        cache_key = _build_llm_cache_key(
            "text", domain, user_model, temperature, system_instruction, prompt
        )
        if use_cache:
            cached = _cache_get(cache_key)
            if isinstance(cached, str) and cached:
                return cached

        client = get_http_client()

        # Tầng chính: vLLM self-hosted (máy chủ riêng, không chia sẻ VRAM với Whisper/YOLO, không phụ thuộc hạn mức cloud)
        vllm_text = await LLMGateway._call_vllm_text(
            prompt=prompt, system_instruction=system_instruction, temperature=temperature
        )
        if vllm_text:
            if use_cache:
                _cache_set(cache_key, vllm_text)
            return vllm_text

        attempt_plan = build_gemini_attempt_plan(domain=domain, max_attempts=4)

        for idx, (api_key, model_name) in enumerate(attempt_plan):
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent"
            body: Dict[str, Any] = {
                "contents": [{"role": "user", "parts": [{"text": prompt}]}],
                "generationConfig": _apply_fast_thinking_config(
                    model_name,
                    {
                        "temperature": temperature,
                        "maxOutputTokens": 1200,
                    },
                ),
            }
            if system_instruction:
                body["systemInstruction"] = {"parts": [{"text": system_instruction}]}

            try:
                res = await client.post(
                    url,
                    headers={"x-goog-api-key": api_key},
                    json=body,
                    timeout=11.0,
                )
                if res.status_code in (400, 403, 404, 429, 503):
                    err_body = res.text[:260]
                    mark_key_model_cooldown(api_key, model_name, res.status_code, err_body)
                    logger.warning(
                        "Gemini key/model rotated on upstream status",
                        domain=domain,
                        key_mask=mask_api_key(api_key),
                        model=model_name,
                        status=res.status_code,
                        attempt=idx + 1,
                    )
                    continue
                res.raise_for_status()
                data = res.json()
                candidates: List[Dict[str, Any]] = data.get("candidates") or []
                if candidates:
                    parts = (candidates[0].get("content") or {}).get("parts") or []
                    text = "".join(str(p.get("text") or "") for p in parts if not p.get("thought")).strip()
                    if text:
                        if use_cache:
                            _cache_set(cache_key, text)
                        return text
            except Exception as e:
                logger.warning(
                    "Gemini REST call failed, rotating to next key/provider",
                    domain=domain,
                    key_mask=mask_api_key(api_key),
                    model=model_name,
                    error=str(e),
                )

        # Tầng dự phòng cuối (Cross-Vendor Ultra-Fast LPU): Groq Cloud (`qwen/qwen3.8-27b` -> `openai/gpt-oss-120b`)
        groq_text = await LLMGateway._call_groq_text(
            prompt=prompt,
            system_instruction=system_instruction,
            temperature=temperature,
        )
        if groq_text:
            if use_cache:
                _cache_set(cache_key, groq_text)
            return groq_text

        raise RuntimeError("Failed to generate response from all available LLM backends")

    @staticmethod
    async def generate_structured_json(
        prompt: str,
        system_instruction: str = "",
        temperature: float = 0.15,
        max_output_tokens: int = 2800,
        domain: str = "default",
        use_cache: bool = True,
    ) -> Dict[str, Any]:
        """Sinh JSON cấu trúc qua vLLM self-hosted (`response_format=json_object`, tầng chính) -> bể khóa Gemini
        (`responseMimeType='application/json'`) -> dự phòng Groq `json_object`."""
        user_model = resolve_gemini_model_name(settings.GEMINI_MODEL)
        cache_key = _build_llm_cache_key(
            "json", domain, user_model, temperature, system_instruction, prompt
        )
        if use_cache:
            cached = _cache_get(cache_key)
            if isinstance(cached, dict) and cached:
                return cached

        # Tầng chính: vLLM self-hosted (máy chủ riêng, không chia sẻ VRAM với Whisper/YOLO, không phụ thuộc hạn mức cloud)
        vllm_parsed_primary = await LLMGateway._call_vllm_structured_json(
            prompt=prompt,
            system_instruction=system_instruction,
            temperature=temperature,
            max_tokens=max_output_tokens,
        )
        if isinstance(vllm_parsed_primary, dict) and vllm_parsed_primary:
            if use_cache:
                _cache_set(cache_key, vllm_parsed_primary)
            return copy.deepcopy(vllm_parsed_primary)

        client = get_http_client()
        attempt_plan = build_gemini_attempt_plan(domain=domain, max_attempts=4)

        for idx, (api_key, model_name) in enumerate(attempt_plan):
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent"
            body: Dict[str, Any] = {
                "contents": [{"role": "user", "parts": [{"text": prompt}]}],
                "generationConfig": _apply_fast_thinking_config(
                    model_name,
                    {
                        "temperature": temperature,
                        "maxOutputTokens": max_output_tokens,
                        "responseMimeType": "application/json",
                    },
                ),
            }
            if system_instruction:
                body["systemInstruction"] = {"parts": [{"text": system_instruction}]}

            try:
                res = await client.post(
                    url,
                    headers={"x-goog-api-key": api_key},
                    json=body,
                    timeout=14.0,
                )
                if res.status_code in (400, 403, 404, 429, 503):
                    err_body = res.text[:260]
                    mark_key_model_cooldown(api_key, model_name, res.status_code, err_body)
                    logger.warning(
                        "Structured JSON Gemini key/model rotated",
                        domain=domain,
                        key_mask=mask_api_key(api_key),
                        model=model_name,
                        status=res.status_code,
                        attempt=idx + 1,
                    )
                    continue
                res.raise_for_status()
                candidates: List[Dict[str, Any]] = res.json().get("candidates") or []
                if candidates:
                    parts = (candidates[0].get("content") or {}).get("parts") or []
                    raw_text = "".join(str(p.get("text") or "") for p in parts if not p.get("thought")).strip()
                    if raw_text:
                        cleaned = re.sub(
                            r"^```(?:json)?\s*|\s*```$", "", raw_text, flags=re.IGNORECASE
                        ).strip()
                        parsed = json.loads(cleaned)
                        if isinstance(parsed, dict):
                            if use_cache:
                                _cache_set(cache_key, parsed)
                            return copy.deepcopy(parsed)
            except Exception as exc:
                logger.warning(
                    "Structured JSON Gemini call failed, trying next key/provider",
                    domain=domain,
                    key_mask=mask_api_key(api_key),
                    model=model_name,
                    error=str(exc),
                )

        # Dự phòng chéo nhà cung cấp qua Groq LPU (`json_object`)
        groq_parsed = await LLMGateway._call_groq_structured_json(
            prompt=prompt,
            system_instruction=system_instruction,
            temperature=temperature,
            max_tokens=max_output_tokens,
        )
        if isinstance(groq_parsed, dict) and groq_parsed:
            if use_cache:
                _cache_set(cache_key, groq_parsed)
            return copy.deepcopy(groq_parsed)

        raise RuntimeError("Structured JSON LLM backend unavailable or unconfigured")

    @staticmethod
    async def generate_multimodal_json(
        prompt: str,
        inline_base64: Optional[str] = None,
        mime_type: str = "application/pdf",
        system_instruction: str = "",
        temperature: float = 0.0,
        max_output_tokens: int = 2800,
        domain: str = "career",
        use_cache: bool = True,
        media_bytes: Optional[bytes] = None,
    ) -> Dict[str, Any]:
        """Gọi Gemini Multimodal (`inlineData`, ví dụ `application/pdf` ~258 tokens/trang) xoay vòng đa khóa có lưu đệm SHA-256."""
        effective_b64 = (inline_base64 or "").strip()
        if not effective_b64 and media_bytes:
            effective_b64 = base64.b64encode(media_bytes).decode("ascii")
        if not effective_b64:
            raise ValueError("Missing inline_base64 or media_bytes for multimodal call")

        user_model = resolve_gemini_model_name(settings.GEMINI_MODEL)
        blob_digest = hashlib.sha256(effective_b64.encode("ascii", errors="ignore")).hexdigest()
        cache_key = _build_llm_cache_key(
            f"mm_json:{mime_type}:{blob_digest}",
            domain,
            user_model,
            temperature,
            system_instruction,
            prompt,
        )
        if use_cache:
            cached = _cache_get(cache_key)
            if isinstance(cached, dict) and cached:
                return cached

        client = get_http_client()
        attempt_plan = build_gemini_attempt_plan(domain=domain, max_attempts=4)
        if not attempt_plan:
            raise RuntimeError("Multimodal Gemini key unavailable or unconfigured")

        for idx, (api_key, model_name) in enumerate(attempt_plan):
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent"
            body: Dict[str, Any] = {
                "contents": [
                    {
                        "role": "user",
                        "parts": [
                            {"inlineData": {"mimeType": mime_type, "data": effective_b64}},
                            {"text": prompt},
                        ],
                    }
                ],
                "generationConfig": _apply_fast_thinking_config(
                    model_name,
                    {
                        "temperature": temperature,
                        "maxOutputTokens": max_output_tokens,
                        "responseMimeType": "application/json",
                    },
                ),
            }
            if system_instruction:
                body["systemInstruction"] = {"parts": [{"text": system_instruction}]}

            try:
                res = await client.post(
                    url,
                    headers={"x-goog-api-key": api_key},
                    json=body,
                    timeout=18.0,
                )
                if res.status_code in (400, 403, 404, 429, 503):
                    err_body = res.text[:260]
                    mark_key_model_cooldown(api_key, model_name, res.status_code, err_body)
                    logger.warning(
                        "Multimodal Gemini key/model rotated",
                        domain=domain,
                        key_mask=mask_api_key(api_key),
                        model=model_name,
                        status=res.status_code,
                        attempt=idx + 1,
                    )
                    continue
                res.raise_for_status()
                candidates: List[Dict[str, Any]] = res.json().get("candidates") or []
                if candidates:
                    parts = (candidates[0].get("content") or {}).get("parts") or []
                    raw_text = "".join(str(p.get("text") or "") for p in parts if not p.get("thought")).strip()
                    if raw_text:
                        cleaned = re.sub(
                            r"^```(?:json)?\s*|\s*```$", "", raw_text, flags=re.IGNORECASE
                        ).strip()
                        parsed = json.loads(cleaned)
                        if isinstance(parsed, dict):
                            if use_cache:
                                _cache_set(cache_key, parsed)
                            return copy.deepcopy(parsed)
            except Exception as exc:
                logger.warning(
                    "Multimodal JSON Gemini call failed, trying next key/model",
                    domain=domain,
                    key_mask=mask_api_key(api_key),
                    model=model_name,
                    error=str(exc),
                )

        raise RuntimeError("Multimodal JSON LLM backend unavailable")
