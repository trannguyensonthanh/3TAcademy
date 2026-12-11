"""Bộ sinh Vector Ngữ nghĩa Đa ngôn ngữ 1024 chiều (`embedder.py` — Multilingual Neural ONNX Bi-Encoder).

Vai trò trong kiến trúc 3 tầng (Frontend `apps/web` <-> Backend `apps/api` <-> AI Service `apps/ai-service`):
- Mã hóa câu hỏi tiếng Việt / thuật ngữ kỹ thuật Anh-Việt và tài liệu học tập thành vector đơn vị 1024 chiều
  (`||v||_2 = 1.0`, khớp tuyệt đối cột `knowledge_chunks.embedding vector(1024)` của PostgreSQL `pgvector`).
- **Kiến trúc Neural Bi-Encoder thực thụ (`FastEmbed ONNX`):**
  + Sử dụng mô hình Transformer đa ngôn ngữ theo `settings.EMBEDDING_MODEL_NAME`
    (mặc định `sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2` hoặc nâng cấp `intfloat/multilingual-e5-large` 1024-dim qua `.env`).
  + **Phép nhúng đẳng cự 1024 chiều (`project_to_1024_isometric`):**
    Với mô hình có số chiều gốc `d < 1024` (ví dụ `d = 384`), vector chuẩn hóa L2 được nhúng đẳng cự vào không gian con
    trực giao đầu tiên `[z_1, ..., z_d, 0, ..., 0]` của `R^1024`, bảo toàn chính xác tuyệt đối `100%` tích vô hướng
    và khoảng cách Cosine (`u · v = z_u · z_v`, không méo số học như chiếu ngẫu nhiên). Với mô hình `d = 1024`
    (`multilingual-e5-large`, `Qwen3-Embedding-0.6B`), vector đi thẳng nguyên bản 1024 chiều.
  + **Đồng bộ không gian Vector với PostgreSQL (`ensure_db_knowledge_chunks_neural_synced`):**
    Tự động mã hóa lại các bản ghi `knowledge_chunks` (vốn được khởi tạo tạm bằng hash từ `seed.ts`) sang đúng
    không gian Neural Embedding đang cấu hình ngay lần truy vấn đầu tiên sau khi khởi động service.
  + Giữ riêng hàm `compute_feature_hash_embedding_1024()` để phục vụ chạy đối chứng (Ablation) trong `evals/rag/`.
"""

import asyncio
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
import logging
import math
import os
import re
import struct
import threading
import unicodedata
from typing import Any, Dict, List, Optional, Sequence, Tuple
import numpy as np

from ..core.config import settings
from ..core.model_registry import EMBEDDING_MODELS_DIR, has_package, resolve_onnx_providers

logger = logging.getLogger(__name__)

_embed_executor = ThreadPoolExecutor(
    max_workers=max(2, min(4, (os.cpu_count() or 2))),
    thread_name_prefix="rag-embed",
)
_embedder_lock = threading.Lock()
_neural_embedder: Any = None
_loaded_model_name: Optional[str] = None
_failed_model_name: Optional[str] = None
_runtime_embedding_override: Optional[str] = None
_custom_bge_m3_registered: bool = False
_batch_vector_cache: Dict[Tuple[str, bool, str], Tuple[float, ...]] = {}

_db_sync_lock = asyncio.Lock()
_db_synced_for_model: Optional[str] = None
_db_synced_signature: Optional[Tuple[str, int, int, str, int, int, int, int]] = None


def _to_int32(n: int) -> int:
    """Ép kiểu số nguyên có dấu 32-bit (Int32 two's complement) phục vụ hàm băm đối chứng legacy."""
    n &= 0xFFFFFFFF
    return n - 0x100000000 if (n & 0x80000000) else n


def _imul32(a: int, b: int) -> int:
    """Mô phỏng `Math.imul(a, b)` 32-bit phục vụ hàm băm đối chứng legacy."""
    return _to_int32((a & 0xFFFFFFFF) * (b & 0xFFFFFFFF))


def make_deterministic_vector(seed_num: int, dims: int = 1024) -> List[float]:
    """Sinh vector đơn vị (L2-normalized) tất định dùng làm fallback an toàn cho chuỗi rỗng."""
    vec: List[float] = []
    norm_sq = 0.0
    for i in range(dims):
        val = math.sin(seed_num * 17.31 + i * 0.73) * math.cos(seed_num * 3.17 - i * 0.29)
        vec.append(val)
        norm_sq += val * val
    norm = math.sqrt(norm_sq) or 1.0
    return [round(v / norm, 6) for v in vec]


def _clean_unicode_text(text: str) -> str:
    """Làm sạch văn bản nhưng bảo toàn trọn vẹn dấu tiếng Việt và ký hiệu kỹ thuật (`_`, `+`, `-`)."""
    lowered = (text or "").lower()
    out_chars: List[str] = []
    for ch in lowered:
        cat = unicodedata.category(ch)
        if cat.startswith("L") or cat.startswith("N") or ch in ("_", "+", "-") or ch.isspace():
            out_chars.append(ch)
        else:
            out_chars.append(" ")
    return re.sub(r"\s+", " ", "".join(out_chars)).strip()


def _utf16_code_units(s: str) -> Tuple[int, ...]:
    raw = s.encode("utf-16-le")
    return struct.unpack(f"<{len(raw) // 2}H", raw)


def compute_feature_hash_embedding_1024(text: str, dims: int = 1024) -> List[float]:
    """Hàm băm đặc trưng từ vựng FNV-1a cũ (giữ lại tường minh để chạy đối chứng lịch sử trong `evals/rag/`)."""
    cleaned = _clean_unicode_text(text)
    if not cleaned:
        return make_deterministic_vector(1, dims)

    tokens = [t for t in cleaned.split(" ") if len(_utf16_code_units(t)) >= 2]
    features: List[Tuple[str, float]] = []
    for i, tk in enumerate(tokens):
        features.append((f"u:{tk}", 1.5))
        if i + 1 < len(tokens):
            features.append((f"b:{tk}_{tokens[i + 1]}", 2.0))
        if len(tk) >= 4:
            for j in range(0, len(tk) - 3):
                features.append((f"c:{tk[j : j + 4]}", 0.6))

    vec = [0.0] * dims
    for feat_token, weight in features:
        h1 = 2166136261
        h2 = 16777619
        for code in _utf16_code_units(feat_token):
            h1 = _to_int32(h1 ^ code)
            h1 = _imul32(h1, 16777619)
            h2 = _to_int32(h2 ^ code)
            h2 = _imul32(h2, 1099511627)

        idx1 = abs(h1) % dims
        idx2 = abs(h2) % dims
        sign1 = 1.0 if (h1 & 1) == 0 else -1.0
        sign2 = 1.0 if (h2 & 1) == 0 else -1.0
        vec[idx1] += sign1 * weight
        vec[idx2] += sign2 * (weight * 0.5)

    norm_sq = sum(v * v for v in vec)
    if norm_sq == 0.0:
        return make_deterministic_vector(1, dims)
    norm = math.sqrt(norm_sq)
    return [round(v / norm, 6) for v in vec]


def _ensure_custom_onnx_models_registered() -> None:
    """Đăng ký sẵn các bản Quantized INT8 ONNX 1024-dim (`multilingual-e5-large` & `BAAI/bge-m3`) vào `FastEmbed`."""
    global _custom_bge_m3_registered
    if _custom_bge_m3_registered or not has_package("fastembed"):
        return
    try:
        from fastembed import TextEmbedding
        from fastembed.common.model_description import ModelSource, PoolingType

        existing = {m["model"].lower() for m in TextEmbedding.list_supported_models()}
        if "xenova/multilingual-e5-large" not in existing:
            TextEmbedding.add_custom_model(
                model="Xenova/multilingual-e5-large",
                pooling=PoolingType.MEAN,
                normalization=True,
                sources=ModelSource(hf="Xenova/multilingual-e5-large"),
                dim=1024,
                model_file="onnx/model_quantized.onnx",
                description="Multilingual-E5-Large 1024-dim Asymmetric Bi-Encoder (Quantized INT8 ONNX, ~536 MB)",
                license="MIT",
                size_in_gb=0.54,
            )
        for alias in ("BAAI/bge-m3", "Xenova/bge-m3"):
            if alias.lower() not in existing:
                TextEmbedding.add_custom_model(
                    model=alias,
                    pooling=PoolingType.CLS,
                    normalization=True,
                    sources=ModelSource(hf="Xenova/bge-m3"),
                    dim=1024,
                    model_file="onnx/model_quantized.onnx",
                    description="BAAI BGE-M3 Multilingual 1024-dim Dense Bi-Encoder (Quantized INT8 ONNX, ~543 MB)",
                    license="MIT",
                    size_in_gb=0.55,
                )
        _custom_bge_m3_registered = True
    except Exception as exc:
        logger.debug("Custom ONNX model registration note: %s", exc)


def _resolve_fastembed_model_id(target_model: str) -> str:
    """Ánh xạ `intfloat/multilingual-e5-large` sang gói Quantized INT8 ONNX tự chứa (`536 MB`) thay vì bản `.tar.gz` FP32 `2.24 GB` cũ."""
    if target_model.strip().lower() == "intfloat/multilingual-e5-large":
        return "Xenova/multilingual-e5-large"
    return target_model.strip()


def get_active_embedding_model_name() -> str:
    return (
        _runtime_embedding_override
        or settings.EMBEDDING_MODEL_NAME
        or "intfloat/multilingual-e5-large"
    ).strip()


def set_runtime_embedding_model(model_name: Optional[str]) -> None:
    """Cho phép chuyển đổi động mô hình Embedding khi chạy Benchmark 3 Backbone và giải phóng sạch RAM."""
    global _neural_embedder, _loaded_model_name, _failed_model_name, _runtime_embedding_override
    import gc

    cleaned = (model_name or "").strip() or None
    if cleaned != _runtime_embedding_override:
        _runtime_embedding_override = cleaned
        with _embedder_lock:
            _neural_embedder = None
            _loaded_model_name = None
            _failed_model_name = None
        _cached_single_neural_1024.cache_clear()
        _batch_vector_cache.clear()
        gc.collect()


def _get_neural_embedder() -> Any:
    """Khởi tạo lười singleton `fastembed.TextEmbedding` (tự động hạ cấp CUDA -> CPU khi thiếu VRAM/VirtualMem)."""
    global _neural_embedder, _loaded_model_name, _failed_model_name
    target_model = get_active_embedding_model_name()
    if _neural_embedder is not None and _loaded_model_name == target_model:
        return _neural_embedder
    if _failed_model_name == target_model or not has_package("fastembed"):
        return None

    with _embedder_lock:
        if _neural_embedder is not None and _loaded_model_name == target_model:
            return _neural_embedder
        if _failed_model_name == target_model:
            return None
        try:
            from fastembed import TextEmbedding

            _ensure_custom_onnx_models_registered()
            EMBEDDING_MODELS_DIR.mkdir(parents=True, exist_ok=True)
            fastembed_id = _resolve_fastembed_model_id(target_model)
            # Các gói FastEmbed ONNX lượng tử hóa động INT8 (`MatMulInteger` / `DynamicQuantizeLinear`)
            # chạy thuần trên `CPUExecutionProvider` (AVX2/VNNI) nhanh và tiết kiệm bộ nhớ hơn nhiều so với
            # `CUDAExecutionProvider` (vốn chèn 336 nút `MemcpyToHost` qua PCIe và cấp phát đệm pinned lớn).
            is_int8_quantized = (
                fastembed_id.lower().startswith("xenova/")
                or "bge-m3" in fastembed_id.lower()
                or "minilm-l12-v2" in fastembed_id.lower()
                or fastembed_id.lower().endswith("-q")
            )
            cpu_threads = max(2, min(4, os.cpu_count() or 4))
            chosen_providers = (
                ["CPUExecutionProvider"] if is_int8_quantized else resolve_onnx_providers()
            )
            try:
                _neural_embedder = TextEmbedding(
                    model_name=fastembed_id,
                    cache_dir=str(EMBEDDING_MODELS_DIR),
                    providers=chosen_providers,
                    threads=cpu_threads,
                )
            except Exception as cuda_exc:
                if "CPUExecutionProvider" in chosen_providers and len(chosen_providers) > 1:
                    logger.warning("CUDA FastEmbed alloc tight (%s), retrying on CPUExecutionProvider", cuda_exc)
                    _neural_embedder = TextEmbedding(
                        model_name=fastembed_id,
                        cache_dir=str(EMBEDDING_MODELS_DIR),
                        providers=["CPUExecutionProvider"],
                        threads=cpu_threads,
                    )
                else:
                    raise
            _loaded_model_name = target_model
            return _neural_embedder
        except Exception as exc:
            _failed_model_name = target_model
            logger.warning("FastEmbed neural model load failed, using hash fallback: %s", exc)
            return None


def _prepare_model_input_text(text: str, model_name: str, is_query: bool) -> str:
    """Chuẩn bị tiền tố đặc thù cho dòng mô hình bất đối xứng (như `multilingual-e5-*` cần `query:` / `passage:`)."""
    cleaned = re.sub(r"\s+", " ", (text or "").strip())
    if not cleaned:
        return ""
    lower_model = model_name.lower()
    if "e5" in lower_model:
        prefix = "query: " if is_query else "passage: "
        if not cleaned.lower().startswith(("query:", "passage:")):
            return f"{prefix}{cleaned}"
    return cleaned


def project_to_1024_isometric(raw_vec: np.ndarray, target_dim: int = 1024) -> List[float]:
    """Ánh xạ đẳng cự vector neural bất kỳ số chiều `d` sang `vector(1024)` chuẩn hóa L2 bảo toàn Cosine."""
    arr = np.asarray(raw_vec, dtype=np.float64).ravel()
    if arr.size == 0:
        return make_deterministic_vector(1, target_dim)

    if arr.size > target_dim:
        arr = arr[:target_dim]

    norm = float(np.linalg.norm(arr))
    if norm <= 1e-12:
        return make_deterministic_vector(1, target_dim)
    unit = arr / norm

    if unit.size == target_dim:
        return [round(float(v), 6) for v in unit]

    padded = np.zeros(target_dim, dtype=np.float64)
    padded[: unit.size] = unit
    return [round(float(v), 6) for v in padded]


@lru_cache(maxsize=2048)
def _cached_single_neural_1024(
    model_name: str, is_query: bool, normalized_text: str
) -> Optional[Tuple[float, ...]]:
    model = _get_neural_embedder()
    if model is None:
        return None
    prepared = _prepare_model_input_text(normalized_text, model_name, is_query=is_query)
    if not prepared:
        return tuple(make_deterministic_vector(1, 1024))
    with _embedder_lock:
        raw_vec = next(iter(model.embed([prepared])))
    return tuple(project_to_1024_isometric(raw_vec, 1024))


def embed_texts_neural_1024(
    texts: Sequence[str], is_query: bool = False
) -> List[List[float]]:
    """Mã hóa theo lô (Batch ONNX Inference) danh sách văn bản sang không gian Neural 1024 chiều."""
    if not texts:
        return []
    model_name = get_active_embedding_model_name()
    model = _get_neural_embedder()
    if model is None:
        return [compute_feature_hash_embedding_1024(t, 1024) for t in texts]

    prepared_list = [_prepare_model_input_text(t, model_name, is_query=is_query) for t in texts]
    non_empty_indices = [i for i, p in enumerate(prepared_list) if p]
    results: List[List[float]] = [make_deterministic_vector(1, 1024) for _ in texts]

    if non_empty_indices:
        batch_inputs = [prepared_list[i] for i in non_empty_indices]
        with _embedder_lock:
            raw_vectors = list(model.embed(batch_inputs, batch_size=8))
        if len(_batch_vector_cache) > 4096:
            _batch_vector_cache.clear()
        for idx, raw_vec in zip(non_empty_indices, raw_vectors):
            proj = project_to_1024_isometric(raw_vec, 1024)
            results[idx] = proj
            raw_clean = re.sub(r"\s+", " ", (texts[idx] or "").strip())
            if raw_clean:
                _batch_vector_cache[(model_name, is_query, raw_clean)] = tuple(proj)

    return results


def compute_semantic_embedding_1024(
    text: str, dims: int = 1024, is_query: bool = False
) -> List[float]:
    """Mã hóa văn bản thành vector ngữ nghĩa 1024 chiều bằng Multilingual Neural Bi-Encoder (có LRU cache)."""
    raw_clean = re.sub(r"\s+", " ", (text or "").strip())
    if not raw_clean:
        return make_deterministic_vector(1, dims)

    if dims == 1024:
        active_model = get_active_embedding_model_name()
        pre_cached = _batch_vector_cache.get((active_model, is_query, raw_clean))
        if pre_cached is not None:
            return list(pre_cached)
        try:
            cached = _cached_single_neural_1024(
                active_model, is_query, raw_clean
            )
            if cached is not None:
                return list(cached)
        except Exception as exc:
            logger.warning("Neural embedding runtime warning, using fallback: %s", exc)

    return compute_feature_hash_embedding_1024(raw_clean, dims)


def format_pgvector_literal(vec: Sequence[float]) -> str:
    """Định dạng mảng số thực Python thành chuỗi literal chuẩn `pgvector` dạng `"[0.012345,-0.045678,...]"`."""
    return "[" + ",".join(f"{v:.6f}" for v in vec) + "]"


async def embed_query_1024(text: str) -> List[float]:
    """Mã hóa bất đồng bộ câu hỏi truy vấn sang vector Neural 1024 chiều trên worker thread."""
    loop = asyncio.get_running_loop()
    try:
        return await loop.run_in_executor(
            _embed_executor,
            compute_semantic_embedding_1024,
            text,
            1024,
            True,
        )
    except Exception as exc:
        logger.warning("Fallback query embedding warning: %s", exc)
        return make_deterministic_vector(1, 1024)


async def sync_all_db_embeddings_neural(pool: Any, force: bool = False) -> Dict[str, int]:
    """Đồng bộ toàn bộ các bảng có cột `vector(1024)` (`knowledge_chunks`, `courses`, `assessment_items`) sang cùng 1 không gian Neural ONNX.

    Tự động phát hiện cả 2 trường hợp:
    1. Đổi `EMBEDDING_MODEL_NAME` trong `.env` (ví dụ `MiniLM` <-> `multilingual-e5-large` <-> `BAAI/bge-m3`).
    2. Người dùng chạy lại `db:seed` hoặc nạp thêm bản ghi mới trong khi service đang hoạt động (kiểm tra chữ ký O(1) `< 0.5ms`).
    """
    global _db_synced_for_model, _db_synced_signature
    active_model = get_active_embedding_model_name()
    embedder = _get_neural_embedder()
    if embedder is None:
        _db_synced_for_model = active_model
        return {"chunks": 0, "courses": 0, "assessmentItems": 0}

    is_padded_subspace = not any(
        kw in active_model.lower() for kw in ("e5-large", "bge-m3", "jina-embeddings-v3", "1024")
    )

    async with _db_sync_lock:
        try:
            loop = asyncio.get_running_loop()
            updated_chunks = 0
            updated_courses = 0
            updated_items = 0

            async with pool.acquire() as conn:
                sig_row = await conn.fetchrow(
                    """
                    SELECT count(*)::int AS cnt,
                           coalesce(max(id), 0)::int AS max_id,
                           coalesce((SELECT left(embedding::text, 32) FROM knowledge_chunks ORDER BY id DESC LIMIT 1), '') AS tail_vec
                    FROM knowledge_chunks
                    """
                )
                # Chữ ký phải tổng hợp cả `courses` và `assessment_items`, chứ không chỉ `knowledge_chunks`:
                # nếu không, thêm khóa học/câu hỏi mới mà không chạm `knowledge_chunks` sẽ không bao giờ
                # kích hoạt full-resync, khiến vector của các bản ghi mới đó bị bỏ sót vô thời hạn.
                other_sig_row = await conn.fetchrow(
                    """
                    SELECT (SELECT count(*) FROM courses)::int AS c_cnt,
                           coalesce((SELECT max(id) FROM courses), 0)::int AS c_max_id,
                           (SELECT count(*) FROM assessment_items)::int AS i_cnt,
                           coalesce((SELECT max(id) FROM assessment_items), 0)::int AS i_max_id
                    """
                )
                cur_cnt = int(sig_row["cnt"]) if sig_row else 0
                cur_max_id = int(sig_row["max_id"]) if sig_row else 0
                cur_tail = str(sig_row["tail_vec"] or "") if sig_row else ""
                c_cnt = int(other_sig_row["c_cnt"]) if other_sig_row else 0
                c_max_id = int(other_sig_row["c_max_id"]) if other_sig_row else 0
                i_cnt = int(other_sig_row["i_cnt"]) if other_sig_row else 0
                i_max_id = int(other_sig_row["i_max_id"]) if other_sig_row else 0
                probe_sig = (
                    active_model,
                    cur_cnt,
                    cur_max_id,
                    cur_tail,
                    c_cnt,
                    c_max_id,
                    i_cnt,
                    i_max_id,
                )
                needs_full_resync = force or (_db_synced_for_model != active_model) or (_db_synced_signature != probe_sig)

                if needs_full_resync:
                    chunk_rows = await conn.fetch(
                        "SELECT id, content FROM knowledge_chunks ORDER BY id ASC"
                    )
                elif is_padded_subspace:
                    chunk_rows = await conn.fetch(
                        "SELECT id, content FROM knowledge_chunks WHERE abs((embedding::real[])[1024]) > 1e-6 ORDER BY id ASC"
                    )
                else:
                    chunk_rows = []

                if chunk_rows:
                    contents = [str(r["content"] or "") for r in chunk_rows]
                    vecs = await loop.run_in_executor(
                        _embed_executor, embed_texts_neural_1024, contents, False
                    )
                    await conn.executemany(
                        "UPDATE knowledge_chunks SET embedding = $2::vector WHERE id = $1",
                        [(int(r["id"]), format_pgvector_literal(v)) for r, v in zip(chunk_rows, vecs)],
                    )
                    updated_chunks = len(chunk_rows)

                if needs_full_resync:
                    course_rows = await conn.fetch(
                        "SELECT id, title, short_description, slug FROM courses ORDER BY id ASC"
                    )
                    if course_rows:
                        c_texts = [
                            f"{r['title'] or ''} {r['short_description'] or ''} {r['slug'] or ''}".strip()
                            for r in course_rows
                        ]
                        c_vecs = await loop.run_in_executor(
                            _embed_executor, embed_texts_neural_1024, c_texts, False
                        )
                        await conn.executemany(
                            "UPDATE courses SET embedding = $2::vector WHERE id = $1",
                            [(int(r["id"]), format_pgvector_literal(v)) for r, v in zip(course_rows, c_vecs)],
                        )
                        updated_courses = len(course_rows)

                    item_rows = await conn.fetch(
                        """
                        SELECT id,
                               coalesce(prompt_config->>'prompt', prompt_config->>'question_md', '') AS prompt_txt,
                               coalesce(explanation_md, '') AS exp_txt
                        FROM assessment_items
                        ORDER BY id ASC
                        """
                    )
                    if item_rows:
                        i_texts = [
                            f"{r['prompt_txt'] or ''} {r['exp_txt'] or ''}".strip() or f"item-{r['id']}"
                            for r in item_rows
                        ]
                        i_vecs = await loop.run_in_executor(
                            _embed_executor, embed_texts_neural_1024, i_texts, False
                        )
                        await conn.executemany(
                            "UPDATE assessment_items SET item_embedding = $2::vector WHERE id = $1",
                            [(int(r["id"]), format_pgvector_literal(v)) for r, v in zip(item_rows, i_vecs)],
                        )
                        updated_items = len(item_rows)

                post_sig = await conn.fetchrow(
                    """
                    SELECT count(*)::int AS cnt,
                           coalesce(max(id), 0)::int AS max_id,
                           coalesce((SELECT left(embedding::text, 32) FROM knowledge_chunks ORDER BY id DESC LIMIT 1), '') AS tail_vec
                    FROM knowledge_chunks
                    """
                )
                post_other_sig = await conn.fetchrow(
                    """
                    SELECT (SELECT count(*) FROM courses)::int AS c_cnt,
                           coalesce((SELECT max(id) FROM courses), 0)::int AS c_max_id,
                           (SELECT count(*) FROM assessment_items)::int AS i_cnt,
                           coalesce((SELECT max(id) FROM assessment_items), 0)::int AS i_max_id
                    """
                )
                if post_sig and post_other_sig:
                    _db_synced_signature = (
                        active_model,
                        int(post_sig["cnt"]),
                        int(post_sig["max_id"]),
                        str(post_sig["tail_vec"] or ""),
                        int(post_other_sig["c_cnt"]),
                        int(post_other_sig["c_max_id"]),
                        int(post_other_sig["i_cnt"]),
                        int(post_other_sig["i_max_id"]),
                    )

            _db_synced_for_model = active_model
            return {
                "chunks": updated_chunks,
                "courses": updated_courses,
                "assessmentItems": updated_items,
            }
        except Exception as exc:
            logger.warning("Skipped automatic neural vector sync: %s", exc)
            return {"chunks": 0, "courses": 0, "assessmentItems": 0}


async def ensure_db_knowledge_chunks_neural_synced(pool: Any) -> int:
    """Đảm bảo toàn bộ vector trong PostgreSQL luôn đồng bộ cùng không gian Neural hiện tại trước khi truy vấn HNSW."""
    stats = await sync_all_db_embeddings_neural(pool, force=False)
    return int(stats.get("chunks", 0))
