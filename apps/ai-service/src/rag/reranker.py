"""
Two-Stage Retrieval Cross-Encoder Reranker (`reranker.py`)
----------------------------------------------------------
Stage 2 precision filter applied after Stage 1 Hybrid RRF (pgvector HNSW + PostgreSQL tsvector):
- Tier 1: Local ONNX Cross-Encoder (`Xenova/ms-marco-MiniLM-L-6-v2` via `fastembed`).
- Tier 2: Calibrated Hybrid Cross-Scorer combining exact technical identifier match,
  ordered bigram overlap, token IDF coverage, and 1024-dim semantic cosine similarity.

Vai trò trong kiến trúc 3 tầng (Frontend `apps/web` <-> Backend `apps/api` <-> AI Service `apps/ai-service`):
- Thực thi Giai đoạn 2 (Precision Reranking) của kiến trúc truy xuất 2 tầng (Two-Stage Retrieval):
  sau khi Giai đoạn 1 (`retriever.py`) kéo về tập ứng viên rộng bằng Bi-Encoder/BM25, Cross-Encoder đọc
  đồng thời cặp `(Query, Document)` để tinh lọc và sắp xếp lại Top-K đoạn văn bản chính xác nhất đưa vào LLM.
- Hỗ trợ pha trộn (ensemble) giữa Cross-Encoder ONNX local (`58%`) và bộ chấm hiệu chuẩn đa ngôn ngữ (`42%`),
  giúp vẫn chính xác cao trên tiếng Việt chuyên ngành, đồng thời cộng điểm ưu tiên theo mốc giây video (`±30s`)
  khi học viên hỏi trực tiếp nội dung đang phát.

Liên kết chéo (Cross-layer):
- Được gọi bởi node `grade_documents_node` trong `src/rag/agent_graph.py`.
- Sử dụng `RERANKER_MODELS_DIR`, `has_package` (`src/core/model_registry.py`) và
  `compute_semantic_embedding_1024` (`src/rag/embedder.py`).
"""

import math
import re
from typing import Any, Dict, List, Tuple
import numpy as np

from ..core.config import settings
from ..core.logging import logger
from ..core.model_registry import RERANKER_MODELS_DIR, has_package, resolve_onnx_providers
from .embedder import compute_semantic_embedding_1024
from .retriever import VI_CONVERSATIONAL_STOPWORDS

# Biến toàn cục giữ singleton mô hình ONNX Cross-Encoder sau lần nạp đầu tiên (tránh nạp lại vào RAM mỗi request).
_cross_encoder_instance: Any = None
_loaded_reranker_name: str = ""
_failed_reranker_name: str = ""
_runtime_reranker_override: str = ""


def get_active_reranker_model_name() -> str:
    # "BAAI/bge-reranker-v2-m3-int8" không có trong danh sách model gốc của `fastembed`
    # và chưa được đăng ký custom-model (nguồn ONNX quantized), nên tải sẽ âm thầm thất bại
    # và rơi về Tier 2 (calibrated cross-scorer) mà không có cảnh báo rõ ràng. Giữ mặc định
    # là model fastembed hỗ trợ sẵn cho tới khi nguồn ONNX của bge-reranker-v2-m3 được xác minh.
    return (
        _runtime_reranker_override
        or settings.RERANKER_MODEL_NAME
        or "Xenova/ms-marco-MiniLM-L-6-v2"
    ).strip()


def set_runtime_reranker_model(model_name: str | None) -> None:
    """Cho phép kịch bản Benchmark chuyển đổi động mô hình Reranker và giải phóng RAM của phiên cũ."""
    global _cross_encoder_instance, _loaded_reranker_name, _failed_reranker_name, _runtime_reranker_override
    import gc

    new_name = (model_name or "").strip()
    if new_name != _runtime_reranker_override:
        _runtime_reranker_override = new_name
        _cross_encoder_instance = None
        _loaded_reranker_name = ""
        _failed_reranker_name = ""
        gc.collect()


def _get_onnx_cross_encoder() -> Any:
    """Khởi tạo lười (lazy load) mô hình Cross-Encoder ONNX theo `get_active_reranker_model_name()` qua `fastembed`."""
    global _cross_encoder_instance, _loaded_reranker_name, _failed_reranker_name
    target_name = get_active_reranker_model_name()
    if _cross_encoder_instance is not None and _loaded_reranker_name == target_name:
        return _cross_encoder_instance
    if _failed_reranker_name == target_name or not has_package("fastembed"):
        return None
    try:
        from fastembed.rerank.cross_encoder import TextCrossEncoder

        RERANKER_MODELS_DIR.mkdir(parents=True, exist_ok=True)
        is_int8_quantized = "int8" in target_name.lower() or target_name.lower().startswith("xenova/")
        cpu_threads = max(2, min(4, __import__("os").cpu_count() or 4))
        chosen_providers = (
            ["CPUExecutionProvider"] if is_int8_quantized else resolve_onnx_providers()
        )
        try:
            _cross_encoder_instance = TextCrossEncoder(
                model_name=target_name,
                cache_dir=str(RERANKER_MODELS_DIR),
                providers=chosen_providers,
                threads=cpu_threads,
            )
        except Exception as cuda_exc:
            if "CPUExecutionProvider" in chosen_providers and len(chosen_providers) > 1:
                logger.warning("CUDA Reranker alloc tight, retrying CPUExecutionProvider", error=str(cuda_exc))
                _cross_encoder_instance = TextCrossEncoder(
                    model_name=target_name,
                    cache_dir=str(RERANKER_MODELS_DIR),
                    providers=["CPUExecutionProvider"],
                    threads=cpu_threads,
                )
            else:
                raise
        _loaded_reranker_name = target_name
        return _cross_encoder_instance
    except Exception as exc:
        _failed_reranker_name = target_name
        logger.warning("ONNX Cross-Encoder unavailable, using calibrated cross-scorer", error=str(exc))
        return None


def _sigmoid(x: float) -> float:
    """Hàm kích hoạt Logistic Sigmoid `1 / (1 + e^-x)` có kẹp biên `[-20, 20]` tránh tràn số thực (`OverflowError`)."""
    x = max(-20.0, min(20.0, float(x)))
    return 1.0 / (1.0 + math.exp(-x))


def _tokenize_norm(text: str, drop_stopwords: bool = True) -> List[str]:
    """Tách token chữ thường bảo toàn dấu tiếng Việt & ký hiệu kỹ thuật (`_`, `+`, `-`), loại từ đệm hội thoại."""
    raw = re.findall(r"[a-zà-ỹ0-9_+-]{2,}", (text or "").lower())
    out: List[str] = []
    for tk in raw:
        clean = tk.strip("+-_")
        if len(clean) < 2:
            continue
        if drop_stopwords and clean in VI_CONVERSATIONAL_STOPWORDS:
            continue
        out.append(clean)
    return out


def _is_high_idf_identifier(tk: str) -> bool:
    """Nhận diện mã lỗi, tham số cấu hình hoặc tên hàm chuyên ngành (`40p01`, `ef_construction`, `dense_rank`, `sha-256`)."""
    has_digit = any(c.isdigit() for c in tk)
    has_alpha = any(c.isalpha() for c in tk)
    return ("_" in tk) or ("-" in tk) or (has_digit and has_alpha)


def _calibrated_pair_logit(
    q_tokens: List[str],
    q_bigrams: set[Tuple[str, str]],
    q_vec: np.ndarray,
    doc_text: str,
    rrf_prior: float = 0.0,
) -> float:
    """Tính điểm Log-Odds (Logit chưa cắt trần) cho cặp `(Query, Document)` để bảo toàn tính đơn điệu nghiêm ngặt."""
    if not q_tokens or not doc_text:
        return -6.0
    d_tokens = _tokenize_norm(doc_text, drop_stopwords=True)
    if not d_tokens:
        return -6.0

    d_set = set(d_tokens)
    d_bigrams = set(zip(d_tokens, d_tokens[1:]))

    # 1. Độ phủ từ vựng có trọng số IDF — ưu tiên mạnh mã lỗi / định danh kỹ thuật (`w = 3.8`).
    total_w = 0.0
    hit_w = 0.0
    exact_id_hits = 0
    for tk in set(q_tokens):
        if _is_high_idf_identifier(tk):
            w = 3.8
        elif len(tk) >= 5 or any(c.isdigit() for c in tk):
            w = 1.8
        else:
            w = 1.0
        total_w += w
        if tk in d_set:
            hit_w += w
            if _is_high_idf_identifier(tk):
                exact_id_hits += 1
    lexical_cov = hit_w / max(1.0, total_w)

    # 2. Độ khớp cụm 2 từ liên tiếp (Ordered Bigram Overlap)
    bigram_cov = (
        len(q_bigrams.intersection(d_bigrams)) / max(1, len(q_bigrams))
        if q_bigrams
        else 0.0
    )

    # 3. Tương đồng ngữ nghĩa Cosine 1024 chiều (Neural Multilingual Bi-Encoder)
    d_vec = np.array(compute_semantic_embedding_1024(doc_text, 1024, is_query=False), dtype=np.float32)
    denom = float(np.linalg.norm(q_vec) * np.linalg.norm(d_vec))
    sem_cos = float(np.dot(q_vec, d_vec) / denom) if denom > 1e-9 else 0.0

    id_bonus = min(1.4, 0.65 * exact_id_hits)
    return (
        -1.55
        + 3.4 * lexical_cov
        + 2.1 * bigram_cov
        + 2.6 * max(0.0, sem_cos)
        + 22.0 * rrf_prior
        + id_bonus
    )


def rerank_candidates(
    query: str,
    candidates: List[Dict[str, Any]],
    top_k: int = 4,
    current_video_sec: int = 0,
) -> Dict[str, Any]:
    """Xếp hạng lại (Stage 2 Reranking) tập ứng viên từ Hybrid Search để chọn ra `top_k` đoạn liên quan nhất.

    Mục tiêu:
        Tinh lọc độ chính xác (Precision@K) trước khi đưa ngữ cảnh vào LLM; đồng thời trả về
        `maxRelevanceScore` làm căn cứ cho nút CRAG Grade quyết định đi tiếp sang Generate hay quay vòng Rewrite Query.
    Liên kết luồng (Cross-layer):
        Được gọi bởi `grade_documents_node()` trong `src/rag/agent_graph.py`.
    Đầu vào / Đầu ra:
        - Input: `query` (câu hỏi hiện tại), `candidates` (danh sách chunk từ `retriever.py`),
          `top_k` (số chunk giữ lại), `current_video_sec` (giây video hiện tại để cộng thưởng gần thời điểm `+0.08`).
        - Output: Dict `{"backend": str, "maxRelevanceScore": float, "chunks": list[dict]}`.
    """
    # Reranks retrieved chunks using Cross-Encoder scoring + optional temporal proximity boost
    # when the student asks about the current lecture timestamp.
    if not candidates:
        return {
            "backend": "EMPTY",
            "maxRelevanceScore": 0.0,
            "chunks": [],
        }

    # Bước 1: Tiền xử lý câu hỏi 1 lần duy nhất (tokens, bigrams, vector 1024-dim) để tái dùng cho mọi ứng viên.
    docs = [
        f"{c.get('title')}: {c.get('content', '')}".strip(": ")
        if c.get("title")
        else str(c.get("content", ""))
        for c in candidates
    ]
    q_tokens = _tokenize_norm(query, drop_stopwords=True)
    if not q_tokens:
        q_tokens = _tokenize_norm(query, drop_stopwords=False)
    q_bigrams = set(zip(q_tokens, q_tokens[1:]))
    q_vec = np.array(compute_semantic_embedding_1024(query, 1024, is_query=True), dtype=np.float32)

    # Bước 2: Suy luận ONNX Cross-Encoder và tự động điều chỉnh trọng số theo bảng chữ cái đầu vào:
    # - Nếu cấu hình Reranker đa ngôn ngữ (`bge-reranker-v2-m3*`, `jina-reranker-v2*`): trọng số ONNX cao (`0.70`).
    # - Nếu cấu hình `ms-marco-MiniLM-*` (vốn chỉ huấn luyện trên WordPiece tiếng Anh không dấu) gặp câu hỏi có dấu tiếng Việt:
    #   hạ trọng số ONNX xuống `0.12` để tránh nhiễu phân mảnh subword `[UNK]` làm đảo thứ hạng của văn bản tiếng Việt!
    encoder = _get_onnx_cross_encoder()
    onnx_logits: List[float] = []
    backend = "CALIBRATED_HYBRID_CROSS_SCORER"
    model_lower = get_active_reranker_model_name().lower()
    is_multilingual_reranker = any(
        kw in model_lower for kw in ("m3", "multilingual", "xlm", "jina-reranker-v2")
    )
    has_vi_diacritics = bool(re.search(r"[à-ỹđ]", (query or "").lower()))
    onnx_weight = 0.78 if is_multilingual_reranker else (0.12 if has_vi_diacritics else 0.55)

    if encoder is not None:
        try:
            docs_for_ce = [d[:1000] for d in docs]
            raw_scores = [float(s) for s in encoder.rerank(query[:320], docs_for_ce, batch_size=8)]
            if len(raw_scores) == len(candidates):
                onnx_logits = [max(-8.0, min(8.0, s)) for s in raw_scores]
                backend = (
                    "ONNX_CROSS_ENCODER_MULTILINGUAL"
                    if is_multilingual_reranker
                    else "ONNX_CROSS_ENCODER_VI_CALIBRATED"
                )
        except Exception as exc:
            logger.warning("ONNX Cross-Encoder runtime fallback", error=str(exc))
            onnx_logits = []

    # Bước 3: Tổ hợp tuyến tính trực tiếp trên miền Log-Odds (Logit) TRƯỚC khi qua Sigmoid
    # -> Triệt tiêu hoàn toàn lỗi bão hòa trần (`0.995 == 0.995`) làm mất thứ tự ưu tiên giữa hai đoạn điểm cao!
    scored_with_raw: List[Tuple[float, float, Dict[str, Any]]] = []
    for idx, cand in enumerate(candidates):
        rrf_prior = float(cand.get("rrfScore") or cand.get("rrf_score") or 0.0)
        cal_logit = _calibrated_pair_logit(q_tokens, q_bigrams, q_vec, docs[idx], rrf_prior)
        if onnx_logits:
            combined_logit = onnx_weight * onnx_logits[idx] + (1.0 - onnx_weight) * cal_logit
        else:
            combined_logit = cal_logit

        st_sec = cand.get("startSec") if "startSec" in cand else cand.get("start_sec")
        en_sec = cand.get("endSec") if "endSec" in cand else cand.get("end_sec")
        explicit_ts_intent = bool(
            re.search(r"\b(phút|giây|mốc|đoạn này|vừa giảng|vừa rồi)\b", (query or "").lower())
        )
        if (
            current_video_sec > 0
            and st_sec is not None
            and en_sec is not None
            and (explicit_ts_intent or cal_logit >= 0.25)
        ):
            st_f, en_f = float(st_sec), float(en_sec)
            if st_f <= current_video_sec <= en_f:
                combined_logit += 0.55
            elif (st_f - 30.0) <= current_video_sec <= (en_f + 30.0):
                combined_logit += 0.20

        final_prob = _sigmoid(combined_logit)
        enriched = dict(cand)
        enriched["rerankScore"] = round(float(final_prob), 4)
        scored_with_raw.append((combined_logit, rrf_prior, enriched))

    # Bước 4: Sắp xếp giảm dần theo `combined_logit` chính xác số thực dấu phẩy động (phá hòa theo `rrf_prior`).
    scored_with_raw.sort(
        key=lambda item: (
            -item[0],
            -item[1],
            int(item[2].get("chunkId") or item[2].get("id") or 0),
        )
    )
    top_chunks = [item[2] for item in scored_with_raw[:top_k]]
    max_rel = float(top_chunks[0]["rerankScore"]) if top_chunks else 0.0

    return {
        "backend": backend,
        "maxRelevanceScore": round(max_rel, 4),
        "chunks": top_chunks,
    }
