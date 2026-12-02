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

_db_sync_lock = asyncio.Lock()
_db_synced_for_model: Optional[str] = None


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


def get_active_embedding_model_name() -> str:
    return (
        settings.EMBEDDING_MODEL_NAME
        or "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2"
    ).strip()


def _get_neural_embedder() -> Any:
    """Khởi tạo lười singleton `fastembed.TextEmbedding` (tự động nhận CUDA hoặc CPU theo `AI_DEVICE`)."""
    global _neural_embedder, _loaded_model_name
    target_model = get_active_embedding_model_name()
    if _neural_embedder is not None and _loaded_model_name == target_model:
        return _neural_embedder
    if not has_package("fastembed"):
        return None

    with _embedder_lock:
        if _neural_embedder is not None and _loaded_model_name == target_model:
            return _neural_embedder
        try:
            from fastembed import TextEmbedding

            EMBEDDING_MODELS_DIR.mkdir(parents=True, exist_ok=True)
            _neural_embedder = TextEmbedding(
                model_name=target_model,
                cache_dir=str(EMBEDDING_MODELS_DIR),
                providers=resolve_onnx_providers(),
            )
            _loaded_model_name = target_model
            return _neural_embedder
        except Exception as exc:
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
            raw_vectors = list(model.embed(batch_inputs))
        for idx, raw_vec in zip(non_empty_indices, raw_vectors):
            results[idx] = project_to_1024_isometric(raw_vec, 1024)

    return results


def compute_semantic_embedding_1024(
    text: str, dims: int = 1024, is_query: bool = False
) -> List[float]:
    """Mã hóa văn bản thành vector ngữ nghĩa 1024 chiều bằng Multilingual Neural Bi-Encoder (có LRU cache)."""
    raw_clean = re.sub(r"\s+", " ", (text or "").strip())
    if not raw_clean:
        return make_deterministic_vector(1, dims)

    if dims == 1024:
        try:
            cached = _cached_single_neural_1024(
                get_active_embedding_model_name(), is_query, raw_clean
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
    """Đồng bộ toàn bộ các bảng có cột `vector(1024)` (`knowledge_chunks`, `courses`, `assessment_items`) sang cùng 1 không gian Neural ONNX."""
    global _db_synced_for_model
    active_model = get_active_embedding_model_name()
    embedder = _get_neural_embedder()
    if embedder is None:
        _db_synced_for_model = active_model
        return {"chunks": 0, "courses": 0, "assessmentItems": 0}

    is_padded_subspace = "e5-large" not in active_model.lower() and "1024" not in active_model.lower()

    async with _db_sync_lock:
        try:
            loop = asyncio.get_running_loop()
            updated_chunks = 0
            updated_courses = 0
            updated_items = 0

            async with pool.acquire() as conn:
                if force or _db_synced_for_model != active_model:
                    chunk_rows = await conn.fetch(
                        "SELECT id, content FROM knowledge_chunks ORDER BY id ASC"
                    )
                elif is_padded_subspace:
                    # Phát hiện tức thì các bản ghi mới bị chèn bằng vector băm dự phòng (có thành phần đuôi #1024 khác 0)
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

                if force or _db_synced_for_model != active_model:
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
