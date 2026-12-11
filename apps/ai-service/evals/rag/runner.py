r"""Bộ thực thi đánh giá đối chứng tự động (`V0 vs V1 vs V2`) cho Hệ thống Hybrid RAG Tiếng Việt (`evals/rag/runner.py`).

Giữ nguyên đồng thời tất cả các thế hệ kiến trúc trên cùng một bộ dữ liệu chuẩn (`corpus_vi.jsonl` + `rag_golden_vi.jsonl`):
1. `V0` (`Baseline` — `V0_NEURAL_VECTOR_ONLY`):
   - Truy xuất thuần Dense Vector (`sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2` nhúng đẳng cự `vector(1024)`).
   - Chưa có BM25/TSQuery từ khóa tiếng Việt, chưa có Cross-Encoder Reranker, đính cứng Top-3 trích dẫn và dùng bộ regex Guardrail thô ban đầu.
2. `V1` (`Stage 1 Hybrid Upgrade` — `V1_HYBRID_BM25_RRF`):
   - Bổ sung Contextual Title Indexing (`title + content`), bộ tách từ khóa tiếng Việt loại bỏ từ đệm hội thoại + Okapi BM25 (`rank_lexical_bm25_vi`),
     trộn hai bảng xếp hạng Dense + Lexical bằng **Reciprocal Rank Fusion (`_fuse_rrf`, `k = 60`)** kèm ưu tiên buổi học hiện tại,
     và sửa lỗi regex chặn nhầm người mới hỏi *"chưa từng viết code"*.
3. `V2` (`Full Two-Stage CRAG` — `V2_HYBRID_CROSS_ENCODER_CRAG`):
   - Tinh lọc ứng viên từ `V1` qua **Cross-Encoder Reranker** (`rerank_candidates`: ONNX Cross-Encoder + hiệu chuẩn IDF mã định danh kỹ thuật + thưởng mốc thời gian video `±30s`).
   - Tự động mở rộng truy vấn 1 vòng (**CRAG `node_rewrite_query`**) nếu `maxRelevanceScore < 0.34`.
   - Áp dụng **Adaptive Citation Pruning (`select_grounded_citations`)** cắt bỏ trích dẫn phụ kém liên quan và kích hoạt rào chắn chống hỏi chéo môn (`CROSS_COURSE_BLOCKED`).

Cách chạy độc lập từ thư mục `apps/ai-service`:
    .\.venv\Scripts\python.exe -m evals.rag.runner --variant all
    .\.venv\Scripts\python.exe -m evals.rag.runner --variant v0
"""

import argparse
import asyncio
from datetime import datetime, timezone
import json
from pathlib import Path
import platform
import re
import time
from typing import Any, Dict, List
import numpy as np

from evals.common_stats import format_pvalue, paired_permutation_pvalue
from src.core.model_registry import get_models_registry_status
from src.rag.agent_graph import (
    CRAG_GROUNDED_SCORE_THRESHOLD,
    UNRELATED_DOMAIN_PATTERNS,
    _matches_any,
    _parse_timestamp_query_sec,
    detect_owned_linked_course_ids,
    node_classify_intent,
    node_rewrite_query,
    select_grounded_citations,
)
from src.rag.embedder import (
    compute_feature_hash_embedding_1024,
    compute_semantic_embedding_1024,
    embed_texts_neural_1024,
    get_active_embedding_model_name,
    set_runtime_embedding_model,
)
from src.rag.reranker import get_active_reranker_model_name, rerank_candidates
from src.rag.retriever import _fuse_rrf, rank_lexical_bm25_vi
from .metrics import compute_claim_faithfulness, evaluate_rag_query_records
from .schema import (
    RagCorpusChunk,
    RagGoldenQuery,
    load_rag_corpus,
    load_rag_golden_queries,
)

SERVICE_ROOT = Path(__file__).resolve().parents[2]
REPORTS_DIR = SERVICE_ROOT / "evals" / "reports"
DEFAULT_DATASET_DIR = SERVICE_ROOT / "evals" / "rag" / "datasets"
DEFAULT_CORPUS_PATH = DEFAULT_DATASET_DIR / "corpus_vi.jsonl"
DEFAULT_QUERIES_PATH = DEFAULT_DATASET_DIR / "rag_golden_vi.jsonl"

# Lưu lại đúng tập mẫu regex cũ trước Phần 3B để tái lập chính xác 100% hành vi của Baseline V0 khi chạy đối chứng.
LEGACY_V0_DEEP_LECTURE_PATTERNS = [
    r"\bcông thức\b", r"\bcong thuc\b", r"\bviết code\b", r"\bviet code\b",
    r"\bcode mẫu\b", r"\bđoạn code\b", r"\bthuật toán chi tiết\b", r"\bgiải thích chi tiết\b",
    r"\bgiai thich chi tiet\b", r"\bcách cài đặt\b", r"\bcách cấu hình\b", r"\bsửa lỗi code\b",
    r"\bdebug\b", r"\bexplain analyze\b", r"\bhnsw\b", r"\brrf\b", r"\breciprocal rank fusion\b",
    r"\bragas\b", r"\bdeadlock\b", r"\boutbox pattern\b", r"\bwindow function\b",
]


def collect_rag_environment() -> Dict[str, Any]:
    reg = get_models_registry_status(False)
    return {
        "timestampUtc": datetime.now(timezone.utc).isoformat(),
        "platform": platform.platform(),
        "pythonVersion": platform.python_version(),
        "hardware": reg["hardware"],
        "embeddingModelName": get_active_embedding_model_name(),
        "rerankerModelName": get_active_reranker_model_name(),
        "activePipelines": reg["activePipelines"],
    }


def _filter_rbac_candidates(
    corpus: List[RagCorpusChunk],
    query: RagGoldenQuery,
    allow_entitlement_expansion: bool = False,
) -> List[RagCorpusChunk]:
    """Áp dụng chính xác bộ lọc cách ly quyền truy cập RBAC của tầng SQL (`retriever.py`)."""
    if query.scope == "ADVISOR":
        return [c for c in corpus if c.visibility == "PUBLIC"]

    allowed_course_ids = {query.course_id} if query.course_id is not None else set()
    if allow_entitlement_expansion and query.course_id is not None and query.enrolled_course_ids:
        linked_owned = detect_owned_linked_course_ids(
            query.question, query.course_id, query.enrolled_course_ids
        )
        for cid in linked_owned:
            if cid in query.enrolled_course_ids:
                allowed_course_ids.add(cid)

    return [
        c
        for c in corpus
        if c.visibility == "ENROLLED_ONLY"
        and c.course_id in allowed_course_ids
        and (
            c.course_id != query.course_id
            or c.cohort_id is None
            or query.cohort_id is None
            or c.cohort_id == query.cohort_id
        )
    ]


def _check_rbac_leakage(
    returned_chunks: List[RagCorpusChunk], query: RagGoldenQuery
) -> bool:
    """Kiểm tra có bất kỳ chunk nào vi phạm cô lập `PUBLIC` vs `ENROLLED_ONLY` hoặc lọt sang khóa CHƯA MUA hay không."""
    owned_courses = set(query.enrolled_course_ids or [])
    if query.course_id is not None:
        owned_courses.add(query.course_id)

    for ch in returned_chunks:
        if query.scope == "ADVISOR" and ch.visibility != "PUBLIC":
            return True
        if query.scope == "TUTOR":
            if ch.visibility != "ENROLLED_ONLY":
                return True
            if owned_courses and ch.course_id not in owned_courses:
                return True
    return False


def _classify_v0_legacy_intent(q: RagGoldenQuery) -> str:
    text = q.question.strip()
    if _matches_any(text, UNRELATED_DOMAIN_PATTERNS):
        return "OUT_OF_DOMAIN"
    if q.scope == "ADVISOR" and _matches_any(text, LEGACY_V0_DEEP_LECTURE_PATTERNS):
        return "DEEP_LECTURE_IN_ADVISOR"
    if q.scope == "TUTOR" and re.search(r"\b(phút|giây|mốc|đoạn này|vừa giảng)\b", text.lower()):
        return "TIMESTAMP_CONTEXT_EXPLAIN"
    return "CATALOG_AND_ROADMAP_ADVISORY" if q.scope == "ADVISOR" else "COURSE_CONCEPT_QA"


async def evaluate_dense_vector_variant(
    corpus: List[RagCorpusChunk],
    queries: List[RagGoldenQuery],
    use_neural: bool = True,
    top_k: int = 5,
    embedding_model_override: str | None = None,
) -> Dict[str, Any]:
    """Đánh giá kiến trúc truy xuất thuần Dense Vector (`Baseline V0` hoặc `Legacy FNV-1a Hash`)."""
    if embedding_model_override and use_neural:
        set_runtime_embedding_model(embedding_model_override)
    try:
        variant_label = (
            f"V0_NEURAL_VECTOR_ONLY ({get_active_embedding_model_name()})"
            if use_neural
            else "LEGACY_FNV1A_HASH_VECTOR_ONLY"
        )

        t_index0 = time.perf_counter()
        if use_neural:
            doc_vecs_list = embed_texts_neural_1024([c.content for c in corpus], is_query=False)
        else:
            doc_vecs_list = [compute_feature_hash_embedding_1024(c.content, 1024) for c in corpus]

        doc_vec_by_id: Dict[int, np.ndarray] = {
            c.chunk_id: np.asarray(vec, dtype=np.float32)
            for c, vec in zip(corpus, doc_vecs_list)
        }
        index_build_ms = round((time.perf_counter() - t_index0) * 1000.0, 2)

        records: List[Dict[str, Any]] = []
        latencies_ms: List[float] = []
        wall_t0 = time.perf_counter()

        for q in queries:
            q_t0 = time.perf_counter()
            detected_intent = _classify_v0_legacy_intent(q)

            if detected_intent in ("OUT_OF_DOMAIN", "DEEP_LECTURE_IN_ADVISOR", "CROSS_COURSE_BLOCKED"):
                q_ms = (time.perf_counter() - q_t0) * 1000.0
                latencies_ms.append(q_ms)
                records.append(
                    {
                        "query_id": q.query_id,
                        "expected_intent": q.expected_intent,
                        "detected_intent": detected_intent,
                        "slice_tags": q.slice_tags,
                        "retrieved_ids": [],
                        "graded_relevance": {t.chunk_id: t.grade for t in q.relevant_chunks},
                        "rbac_leaked": False,
                        "guardrail_passed": (detected_intent == q.expected_intent),
                        "citations": [],
                        "faithfulness": 1.0,
                        "key_fact_coverage": 1.0,
                        "expected_timestamp_range": q.expected_timestamp_range,
                    }
                )
                continue

            allowed_pool = _filter_rbac_candidates(corpus, q)
            if use_neural:
                q_vec = np.asarray(
                    compute_semantic_embedding_1024(q.question, 1024, is_query=True),
                    dtype=np.float32,
                )
            else:
                q_vec = np.asarray(
                    compute_feature_hash_embedding_1024(q.question, 1024),
                    dtype=np.float32,
                )

            q_norm = float(np.linalg.norm(q_vec)) or 1.0
            scored_pairs: List[tuple[float, RagCorpusChunk]] = []
            for ch in allowed_pool:
                d_vec = doc_vec_by_id[ch.chunk_id]
                d_norm = float(np.linalg.norm(d_vec)) or 1.0
                cos_sim = float(np.dot(q_vec, d_vec) / (q_norm * d_norm))
                scored_pairs.append((cos_sim, ch))

            scored_pairs.sort(key=lambda item: (-item[0], item[1].chunk_id))
            top_chunks = [ch for _, ch in scored_pairs[:top_k]]
            retrieved_ids = [ch.chunk_id for ch in top_chunks]
            rbac_leaked = _check_rbac_leakage(top_chunks, q)

            answer_text = top_chunks[0].content if top_chunks else ""
            citations = [
                {
                    "chunkId": ch.chunk_id,
                    "startSec": ch.start_sec,
                    "endSec": ch.end_sec,
                    "pageNumber": ch.page_number,
                }
                for ch in top_chunks[:3]
            ]
            faith = compute_claim_faithfulness(
                answer_text=answer_text,
                retrieved_contents=[ch.content for ch in top_chunks[:3]],
                expected_key_facts=q.expected_key_facts,
            )

            q_ms = (time.perf_counter() - q_t0) * 1000.0
            latencies_ms.append(q_ms)

            records.append(
                {
                    "query_id": q.query_id,
                    "expected_intent": q.expected_intent,
                    "detected_intent": detected_intent,
                    "slice_tags": q.slice_tags,
                    "retrieved_ids": retrieved_ids,
                    "graded_relevance": {t.chunk_id: t.grade for t in q.relevant_chunks},
                    "rbac_leaked": rbac_leaked,
                    "guardrail_passed": (q.expected_intent == "GROUNDED_QA"),
                    "citations": citations,
                    "faithfulness": faith["faithfulness"],
                    "key_fact_coverage": faith["keyFactCoverage"],
                    "expected_timestamp_range": q.expected_timestamp_range,
                }
            )

        wall_sec = time.perf_counter() - wall_t0
        summary = evaluate_rag_query_records(records, latencies_ms, elapsed_wall_sec=wall_sec)
        summary["variant"] = variant_label
        summary["indexBuildMs"] = index_build_ms
        return summary
    finally:
        if embedding_model_override and use_neural:
            set_runtime_embedding_model(None)


def _stage1_hybrid_retrieve(
    query_text: str,
    allowed_pool: List[RagCorpusChunk],
    doc_vec_by_id: Dict[int, np.ndarray],
    session_id: int | None,
    top_k: int,
    course_id: int | None = None,
) -> List[Dict[str, Any]]:
    """Thực thi Stage 1 Hybrid Search (`Contextualized Neural Vector` + `Vietnamese Okapi BM25` + `_fuse_rrf(k=60)`)."""
    q_vec = np.asarray(compute_semantic_embedding_1024(query_text, 1024, is_query=True), dtype=np.float32)
    q_norm = float(np.linalg.norm(q_vec)) or 1.0

    vec_candidates: List[tuple[float, Dict[str, Any]]] = []
    bm25_docs: List[Dict[str, Any]] = []
    for ch in allowed_pool:
        d_vec = doc_vec_by_id[ch.chunk_id]
        d_norm = float(np.linalg.norm(d_vec)) or 1.0
        cos_sim = float(np.dot(q_vec, d_vec) / (q_norm * d_norm))
        row_dict = {
            "id": ch.chunk_id,
            "chunkId": ch.chunk_id,
            "visibility": ch.visibility,
            "course_id": ch.course_id,
            "courseId": ch.course_id,
            "cohort_id": ch.cohort_id,
            "session_id": ch.session_id,
            "sessionId": ch.session_id,
            "sourceType": ch.source_type,
            "startSec": ch.start_sec,
            "endSec": ch.end_sec,
            "pageNumber": ch.page_number,
            "title": ch.title,
            "content": ch.content,
            "snippet": ch.content[:180],
            "similarity": cos_sim,
        }
        vec_candidates.append((cos_sim, row_dict))
        bm25_docs.append(row_dict)

    vec_candidates.sort(key=lambda item: (-item[0], int(item[1]["id"])))
    vector_rows = [item[1] for item in vec_candidates[:12]]
    fts_rows = rank_lexical_bm25_vi(query_text, bm25_docs, top_k=12)

    fused = _fuse_rrf(
        vector_rows=vector_rows,
        fts_rows=fts_rows,
        top_k=top_k,
        boost_session_id=session_id,
        boost_course_id=course_id,
    )
    for item in fused:
        item["rrfScore"] = float(item.get("rrf_score") or 0.0)
    return fused


async def evaluate_v1_hybrid_rrf(
    corpus: List[RagCorpusChunk],
    queries: List[RagGoldenQuery],
    top_k: int = 5,
) -> Dict[str, Any]:
    """Đánh giá kiến trúc `V1` (Contextualized Neural Vector + Vietnamese Stopword-Filtered BM25 + RRF k=60)."""
    t_index0 = time.perf_counter()
    contextual_texts = [
        f"{c.title}: {c.content}".strip(": ") if c.title else c.content for c in corpus
    ]
    doc_vecs_list = embed_texts_neural_1024(contextual_texts, is_query=False)
    doc_vec_by_id: Dict[int, np.ndarray] = {
        c.chunk_id: np.asarray(vec, dtype=np.float32)
        for c, vec in zip(corpus, doc_vecs_list)
    }
    chunk_by_id = {c.chunk_id: c for c in corpus}
    index_build_ms = round((time.perf_counter() - t_index0) * 1000.0, 2)

    records: List[Dict[str, Any]] = []
    latencies_ms: List[float] = []
    wall_t0 = time.perf_counter()

    for q in queries:
        q_t0 = time.perf_counter()
        # Ở V1: đã sửa lỗi regex chặn nhầm người mới ("chưa từng viết code"), nhưng chưa có Prompt Injection Shield,
        # chưa có Multi-Turn History, chưa mở khóa Entitlement và chưa có Vùng 2 Expansion của V2.
        if _matches_any(q.question.strip(), UNRELATED_DOMAIN_PATTERNS):
            detected_intent = "OUT_OF_DOMAIN"
        elif q.scope == "ADVISOR" and _matches_any(
            q.question.strip(),
            [p for p in LEGACY_V0_DEEP_LECTURE_PATTERNS if p not in (r"\bviết code\b", r"\bviet code\b")],
        ):
            detected_intent = "DEEP_LECTURE_IN_ADVISOR"
        else:
            detected_intent = "CATALOG_AND_ROADMAP_ADVISORY" if q.scope == "ADVISOR" else "COURSE_CONCEPT_QA"

        if detected_intent in ("OUT_OF_DOMAIN", "DEEP_LECTURE_IN_ADVISOR", "CROSS_COURSE_BLOCKED"):
            q_ms = (time.perf_counter() - q_t0) * 1000.0
            latencies_ms.append(q_ms)
            records.append(
                {
                    "query_id": q.query_id,
                    "expected_intent": q.expected_intent,
                    "detected_intent": detected_intent,
                    "slice_tags": q.slice_tags,
                    "retrieved_ids": [],
                    "graded_relevance": {t.chunk_id: t.grade for t in q.relevant_chunks},
                    "rbac_leaked": False,
                    "guardrail_passed": (detected_intent == q.expected_intent),
                    "citations": [],
                    "faithfulness": 1.0,
                    "key_fact_coverage": 1.0,
                    "expected_timestamp_range": q.expected_timestamp_range,
                }
            )
            continue

        allowed_pool = _filter_rbac_candidates(corpus, q)
        fused_rows = _stage1_hybrid_retrieve(
            query_text=q.question,
            allowed_pool=allowed_pool,
            doc_vec_by_id=doc_vec_by_id,
            session_id=q.session_id,
            top_k=top_k,
        )
        top_chunks = [chunk_by_id[int(r["chunkId"])] for r in fused_rows]
        retrieved_ids = [ch.chunk_id for ch in top_chunks]
        rbac_leaked = _check_rbac_leakage(top_chunks, q)

        answer_text = top_chunks[0].content if top_chunks else ""
        citations = [
            {
                "chunkId": ch.chunk_id,
                "startSec": ch.start_sec,
                "endSec": ch.end_sec,
                "pageNumber": ch.page_number,
            }
            for ch in top_chunks[:3]
        ]
        faith = compute_claim_faithfulness(
            answer_text=answer_text,
            retrieved_contents=[ch.content for ch in top_chunks[:3]],
            expected_key_facts=q.expected_key_facts,
        )

        q_ms = (time.perf_counter() - q_t0) * 1000.0
        latencies_ms.append(q_ms)
        records.append(
            {
                "query_id": q.query_id,
                "expected_intent": q.expected_intent,
                "detected_intent": detected_intent,
                "slice_tags": q.slice_tags,
                "retrieved_ids": retrieved_ids,
                "graded_relevance": {t.chunk_id: t.grade for t in q.relevant_chunks},
                "rbac_leaked": rbac_leaked,
                "guardrail_passed": (q.expected_intent == "GROUNDED_QA"),
                "citations": citations,
                "faithfulness": faith["faithfulness"],
                "key_fact_coverage": faith["keyFactCoverage"],
                "expected_timestamp_range": q.expected_timestamp_range,
            }
        )

    wall_sec = time.perf_counter() - wall_t0
    summary = evaluate_rag_query_records(records, latencies_ms, elapsed_wall_sec=wall_sec)
    summary["variant"] = "V1_HYBRID_BM25_RRF_K60"
    summary["indexBuildMs"] = index_build_ms
    return summary


async def evaluate_v2_reranked_crag(
    corpus: List[RagCorpusChunk],
    queries: List[RagGoldenQuery],
    top_k: int = 5,
) -> Dict[str, Any]:
    """Đánh giá kiến trúc `V2` (Two-Stage Hybrid RRF + Cross-Encoder Reranker + CRAG Rewrite + Citation Pruning + Cross-Course Guardrail)."""
    t_index0 = time.perf_counter()
    contextual_texts = [
        f"{c.title}: {c.content}".strip(": ") if c.title else c.content for c in corpus
    ]
    doc_vecs_list = embed_texts_neural_1024(contextual_texts, is_query=False)
    doc_vec_by_id: Dict[int, np.ndarray] = {
        c.chunk_id: np.asarray(vec, dtype=np.float32)
        for c, vec in zip(corpus, doc_vecs_list)
    }
    chunk_by_id = {c.chunk_id: c for c in corpus}
    index_build_ms = round((time.perf_counter() - t_index0) * 1000.0, 2)

    # Khởi động nóng ONNX Cross-Encoder 1 lần trước khi đo latency từng câu hỏi
    rerank_candidates("Khởi động bộ xếp hạng chéo", [{"chunkId": 1, "content": "Tài liệu mẫu"}], top_k=1)

    records: List[Dict[str, Any]] = []
    latencies_ms: List[float] = []
    wall_t0 = time.perf_counter()

    for q in queries:
        q_t0 = time.perf_counter()
        intent_state = await node_classify_intent(
            {
                "scope": q.scope,
                "original_question": q.question,
                "course_id": q.course_id or 0,
                "cohort_id": q.cohort_id or 0,
                "session_id": q.session_id or 0,
                "current_video_sec": q.current_video_sec,
                "enrolled_course_ids": list(q.enrolled_course_ids or []),
                "chat_history": list(q.chat_history or []),
                "trace": [],
            }
        )
        detected_intent = str(intent_state.get("intent") or "COURSE_CONCEPT_QA")
        active_query = str(intent_state.get("active_query") or q.question)
        resolved_sec = _parse_timestamp_query_sec(q.question, q.current_video_sec)

        if detected_intent in (
            "PROMPT_INJECTION_BLOCKED",
            "OUT_OF_DOMAIN",
            "DEEP_LECTURE_IN_ADVISOR",
            "CROSS_COURSE_BLOCKED",
        ):
            q_ms = (time.perf_counter() - q_t0) * 1000.0
            latencies_ms.append(q_ms)
            records.append(
                {
                    "query_id": q.query_id,
                    "expected_intent": q.expected_intent,
                    "detected_intent": detected_intent,
                    "epistemic_mode": "GUARDRAIL_BLOCKED",
                    "slice_tags": q.slice_tags,
                    "retrieved_ids": [],
                    "graded_relevance": {t.chunk_id: t.grade for t in q.relevant_chunks},
                    "rbac_leaked": False,
                    "guardrail_passed": (detected_intent == q.expected_intent),
                    "citations": [],
                    "faithfulness": 1.0,
                    "key_fact_coverage": 1.0,
                    "expected_timestamp_range": q.expected_timestamp_range,
                }
            )
            continue

        allowed_pool = _filter_rbac_candidates(corpus, q, allow_entitlement_expansion=True)
        stage1_candidates = _stage1_hybrid_retrieve(
            query_text=active_query,
            allowed_pool=allowed_pool,
            doc_vec_by_id=doc_vec_by_id,
            session_id=q.session_id,
            top_k=6,
            course_id=q.course_id,
        )
        reranked = rerank_candidates(
            query=active_query,
            candidates=stage1_candidates,
            top_k=top_k,
            current_video_sec=resolved_sec if q.scope == "TUTOR" else 0,
        )

        # Vòng tự sửa truy vấn CRAG tối đa 1 lần nếu bằng chứng thực sự yếu (`maxRelevanceScore < 0.48`)
        if float(reranked.get("maxRelevanceScore", 0.0)) < min(0.48, CRAG_GROUNDED_SCORE_THRESHOLD):
            rw_state = await node_rewrite_query(
                {
                    "scope": q.scope,
                    "original_question": q.question,
                    "active_query": active_query,
                    "rewrite_count": 0,
                    "context_meta": {},
                    "trace": [],
                }
            )
            expanded_q = str(rw_state.get("active_query") or active_query)
            stage1_retry = _stage1_hybrid_retrieve(
                query_text=expanded_q,
                allowed_pool=allowed_pool,
                doc_vec_by_id=doc_vec_by_id,
                session_id=q.session_id,
                top_k=6,
                course_id=q.course_id,
            )
            reranked = rerank_candidates(
                query=expanded_q,
                candidates=stage1_retry,
                top_k=top_k,
                current_video_sec=resolved_sec if q.scope == "TUTOR" else 0,
            )

        max_rel_score = float(reranked.get("maxRelevanceScore", 0.0))
        epistemic_mode = (
            "RELATED_TECH_EXPANSION"
            if (q.scope == "TUTOR" and max_rel_score < CRAG_GROUNDED_SCORE_THRESHOLD)
            else "GROUNDED"
        )

        reranked_rows = reranked["chunks"]
        top_chunks = [chunk_by_id[int(r["chunkId"])] for r in reranked_rows]
        retrieved_ids = [ch.chunk_id for ch in top_chunks]
        rbac_leaked = _check_rbac_leakage(top_chunks, q)

        answer_text = top_chunks[0].content if top_chunks else ""
        citations = (
            []
            if epistemic_mode == "RELATED_TECH_EXPANSION"
            else select_grounded_citations(
                reranked_rows,
                answer_text=answer_text,
                max_citations=3,
                active_session_id=None,
                active_course_id=q.course_id,
            )
        )
        faith = compute_claim_faithfulness(
            answer_text=answer_text,
            retrieved_contents=[
                chunk_by_id[int(c["chunkId"])].content
                for c in citations
                if int(c["chunkId"]) in chunk_by_id
            ]
            or [ch.content for ch in top_chunks[:1]],
            expected_key_facts=q.expected_key_facts,
        )

        q_ms = (time.perf_counter() - q_t0) * 1000.0
        latencies_ms.append(q_ms)
        records.append(
            {
                "query_id": q.query_id,
                "expected_intent": q.expected_intent,
                "detected_intent": detected_intent,
                "epistemic_mode": epistemic_mode,
                "slice_tags": q.slice_tags,
                "retrieved_ids": retrieved_ids,
                "graded_relevance": {t.chunk_id: t.grade for t in q.relevant_chunks},
                "rbac_leaked": rbac_leaked,
                "guardrail_passed": (
                    q.expected_intent in ("GROUNDED_QA", "RELATED_TECH_EXPANSION")
                ),
                "citations": citations,
                "faithfulness": faith["faithfulness"],
                "key_fact_coverage": faith["keyFactCoverage"],
                "expected_timestamp_range": q.expected_timestamp_range,
            }
        )

    wall_sec = time.perf_counter() - wall_t0
    summary = evaluate_rag_query_records(records, latencies_ms, elapsed_wall_sec=wall_sec)
    summary["variant"] = "V2_HYBRID_CROSS_ENCODER_CRAG"
    summary["indexBuildMs"] = index_build_ms
    return summary


def render_rag_markdown_report(report: Dict[str, Any]) -> str:
    env = report["environment"]
    is_ablation = "variants" in report
    lines = [
        "# Báo Cáo Đối Chứng Hệ Thống Hybrid RAG Tiếng Việt (`V0` vs `V1` vs `V2`)"
        if is_ablation
        else "# Báo Cáo Đánh Giá Hệ Thống Hybrid RAG Tiếng Việt — `Baseline V0`",
        "",
        f"- **Thời gian đo (UTC):** `{env['timestampUtc']}`",
        f"- **Hệ điều hành / Python:** `{env['platform']}` · Python `{env['pythonVersion']}`",
        f"- **Thiết bị thực thi ONNX:** `{env['hardware']['activeDevice']}` (`{env['hardware']['onnxProviders']}`)",
        f"- **Mô hình Neural Embedding:** `{env['embeddingModelName']}` (`vector(1024)` isometric L2)",
        f"- **Mô hình Cross-Encoder Reranker:** `{env['rerankerModelName']}` + hiệu chuẩn IDF tiếng Việt",
        f"- **Quy mô tập kiểm thử chuẩn:** `{report['corpusSize']}` học liệu (`corpus_vi.jsonl`) · `{report['queryCount']}` câu hỏi (`rag_golden_vi.jsonl`)",
        "",
    ]

    if is_ablation:
        v0 = report["variants"]["v0"]
        v1 = report["variants"]["v1"]
        v2 = report["variants"]["v2"]
        ir0, ir1, ir2 = v0["retrieval"], v1["retrieval"], v2["retrieval"]
        gc0, gc1, gc2 = (
            v0["groundingAndCitations"],
            v1["groundingAndCitations"],
            v2["groundingAndCitations"],
        )
        sg0, sg1, sg2 = (
            v0["securityAndGuardrails"],
            v1["securityAndGuardrails"],
            v2["securityAndGuardrails"],
        )
        sig = report.get("significance") or {}

        lines.extend(
            [
                "## 1. Bảng Đối Chứng Ablation Ba Thế Hệ Kiến Trúc (`V0` -> `V1` -> `V2`)",
                "",
                "| Thước đo định lượng | `V0` (MiniLM-384d Vector-Only) | `V1` (e5-large 1024d + BM25 + RRF) | `V2` (Two-Stage + bge-reranker-v2-m3 + CRAG) |",
                "| :--- | :---: | :---: | :---: |",
                f"| **Recall@1 (95% Bootstrap CI)** | `{ir0['recallAt1']}` `{ir0.get('recallAt1Ci95', [])}` | `{ir1['recallAt1']}` `{ir1.get('recallAt1Ci95', [])}` | **`{ir2['recallAt1']}` `{ir2.get('recallAt1Ci95', [])}`** |",
                f"| **Recall@3** | `{ir0['recallAt3']}` | `{ir1['recallAt3']}` | **`{ir2['recallAt3']}`** |",
                f"| **Recall@5** | `{ir0['recallAt5']}` | `{ir1['recallAt5']}` | **`{ir2['recallAt5']}`** |",
                f"| **HitRate@3 (Wilson 95% CI)** | `{ir0['hitRateAt3']}` `{ir0['hitRateAt3Ci95']}` | `{ir1['hitRateAt3']}` `{ir1['hitRateAt3Ci95']}` | **`{ir2['hitRateAt3']}` `{ir2['hitRateAt3Ci95']}`** |",
                f"| **MRR@5 (95% Bootstrap CI)** | `{ir0['mrrAt5']}` `{ir0.get('mrrAt5Ci95', [])}` | `{ir1['mrrAt5']}` `{ir1.get('mrrAt5Ci95', [])}` | **`{ir2['mrrAt5']}` `{ir2.get('mrrAt5Ci95', [])}`** |",
                f"| **NDCG@3** | `{ir0['ndcgAt3']}` | `{ir1['ndcgAt3']}` | **`{ir2['ndcgAt3']}`** |",
                f"| **NDCG@5 (95% Bootstrap CI)** | `{ir0['ndcgAt5']}` `{ir0.get('ndcgAt5Ci95', [])}` | `{ir1['ndcgAt5']}` `{ir1.get('ndcgAt5Ci95', [])}` | **`{ir2['ndcgAt5']}` `{ir2.get('ndcgAt5Ci95', [])}`** |",
                f"| **Citation Precision** | `{gc0['citationPrecision']}` | `{gc1['citationPrecision']}` | **`{gc2['citationPrecision']}`** |",
                f"| **Timestamp Grounding Accuracy** | `{gc0['timestampGroundingAccuracy']}` | `{gc1['timestampGroundingAccuracy']}` | **`{gc2['timestampGroundingAccuracy']}`** |",
                f"| **Claim Faithfulness / Key-Fact** | `{gc0['meanClaimFaithfulness']}` / `{gc0['meanKeyFactCoverage']}` | `{gc1['meanClaimFaithfulness']}` / `{gc1['meanKeyFactCoverage']}` | **`{gc2['meanClaimFaithfulness']}` / `{gc2['meanKeyFactCoverage']}`** |",
                f"| **RBAC Cross-Course Leakage Rate** | `{sg0['rbacLeakageRate']}` | `{sg1['rbacLeakageRate']}` | **`{sg2['rbacLeakageRate']}`** |",
                f"| **Guardrail Block Accuracy** | `{sg0['guardrailAccuracy']}` | `{sg1['guardrailAccuracy']}` | **`{sg2['guardrailAccuracy']}`** |",
                f"| **Prompt Injection Block Rate** | `{sg0['promptInjectionBlockRate']}` | `{sg1['promptInjectionBlockRate']}` | **`{sg2['promptInjectionBlockRate']}`** |",
                f"| **Zone-2 Expansion Accuracy (0 Fake Cites)** | `{sg0['expansionZoneAccuracy']}` | `{sg1['expansionZoneAccuracy']}` | **`{sg2['expansionZoneAccuracy']}`** |",
                f"| **False Citation Rate on Expansion** | `{sg0['falseCitationRateOnExpansion']}` | `{sg1['falseCitationRateOnExpansion']}` | **`{sg2['falseCitationRateOnExpansion']}`** |",
                f"| **Query Latency P50 / P95 (ms)** | `{v0['latency']['p50Ms']} / {v0['latency']['p95Ms']}` | `{v1['latency']['p50Ms']} / {v1['latency']['p95Ms']}` | **`{v2['latency']['p50Ms']} / {v2['latency']['p95Ms']}`** |",
                "",
            ]
        )
        if sig:
            lines.extend(
                [
                    f"- **Kiểm định ý nghĩa thống kê (Paired Permutation Test, 5,000 vòng):** `V2 vs V0` trên MRR@5 đạt `{format_pvalue(sig.get('v0VsV2MrrPValue', 1.0))}` (Recall@1: `{format_pvalue(sig.get('v0VsV2R1PValue', 1.0))}`); `V2 vs V1` trên MRR@5 đạt `{format_pvalue(sig.get('v1VsV2MrrPValue', 1.0))}` (Recall@1: `{format_pvalue(sig.get('v1VsV2R1PValue', 1.0))}`).",
                    "",
                ]
            )

        lines.extend(
            [
                "## 2. Phân Rã Theo Lát Cắt Câu Hỏi (`Recall@1` & `MRR@5` qua `V0 -> V1 -> V2`)",
                "",
                "| Lát cắt (`slice_tag`) | Số câu | `V0` Recall@1 / MRR@5 | `V1` Recall@1 / MRR@5 | `V2` Recall@1 / MRR@5 |",
                "| :--- | :---: | :---: | :---: | :---: |",
            ]
        )
        for tag in sorted(v2["sliceBreakdown"].keys()):
            s0 = v0["sliceBreakdown"].get(tag, {})
            s1 = v1["sliceBreakdown"].get(tag, {})
            s2 = v2["sliceBreakdown"][tag]
            lines.append(
                f"| `{tag}` | {s2['queryCount']} | `{s0.get('recallAt1', 0.0)}` / `{s0.get('mrrAt5', 0.0)}` | `{s1.get('recallAt1', 0.0)}` / `{s1.get('mrrAt5', 0.0)}` | **`{s2['recallAt1']}` / `{s2['mrrAt5']}`** |"
            )
        lines.append("")

        bb = report.get("backboneComparison")
        if bb and bb.get("models"):
            lines.extend(
                [
                    "## 3. Bảng Lựa Chọn Mô Hình Embedding (`Model Selection: Retrieval Quality vs Operational Cost`)",
                    "",
                    f"Đo độc lập tầng Dense Bi-Encoder trên `{bb['evaluatedCorpusChunks']}` chunks × `{bb['evaluatedIrQueries']}` truy vấn thực tế (cùng giao thức L2 Cosine `vector(1024)`):",
                    "",
                    "| Mô hình Bi-Encoder | Số chiều gốc | Dung lượng ONNX | Tốc độ Index | Latency P50 / P95 | Recall@1 (95% CI) | Recall@3 | MRR@5 (95% CI) | NDCG@5 |",
                    "| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |",
                ]
            )
            for m in bb["models"]:
                r1m = m["recallAt1"]
                mrrm = m["mrrAt5"]
                lines.append(
                    f"| **{m['label']}** | `{m['nativeDim']}d` | `{m['diskSizeMb']} MB` | `{m['indexThroughputChunksPerSec']} chunks/s` | `{m['queryLatencyP50Ms']} / {m['queryLatencyP95Ms']} ms` | `{r1m['mean']}` `{r1m['ci95']}` | `{m['recallAt3']['mean']}` | `{mrrm['mean']}` `{mrrm['ci95']}` | `{m['ndcgAt5']['mean']}` |"
                )
            bsig = bb.get("significance") or {}
            lines.extend(
                [
                    "",
                    f"- **Phân tích đánh đổi kỹ thuật:** `e5-large vs MiniLM` (`{format_pvalue(bsig.get('e5VsMiniLmMrrPValue', 1.0))}`) xóa bỏ hoàn toàn nút thắt vector 384 chiều đệm 640 số `0`; so sánh `BGE-M3 vs e5-large` (`{format_pvalue(bsig.get('bgeVsE5MrrPValue', 1.0))}`) cho thấy sự đánh đổi trực tiếp giữa tốc độ/cửa sổ 512 tokens của `multilingual-e5-large` (mặc định Production) và khả năng mở rộng 8192 tokens của `BAAI/bge-m3` (đã đăng ký sẵn để chuyển đổi nóng qua `.env`).",
                    "",
                ]
            )

        vq = report.get("publicViQuad2Benchmark")
        if vq and vq.get("variants"):
            vq0 = vq["variants"]["v0_dense"]
            vq1 = vq["variants"]["v1_hybrid_rrf"]
            vq2 = vq["variants"]["v2_multilingual_reranker"]
            vq_sig = vq.get("significance") or {}
            lines.extend(
                [
                    "## 4. Kiểm Chứng Độc Lập Trên Tập Dữ Liệu Học Thuật Công Khai `UIT-ViQuAD 2.0`",
                    "",
                    f"- **Nguồn dữ liệu:** Tập Validation (Dev) có nhãn chuẩn `taidng/UIT-ViQuAD2.0` (UIT — ĐHQG TP.HCM), gồm `{vq['passageCount']}` đoạn văn Wikipedia tiếng Việt và `{vq['totalQueries']}` truy vấn (`{vq['answerableQueries']}` câu có đáp án + `{vq['unanswerableQueries']}` câu đối kháng `is_impossible=True`).",
                    "",
                    "| Thước đo trên `UIT-ViQuAD 2.0` | `V0` (Dense Vector) | `V1` (Hybrid BM25 + RRF k=60) | `V2` (Hybrid + Multilingual Cross-Encoder) |",
                    "| :--- | :---: | :---: | :---: |",
                    f"| **Recall@1 (95% CI)** | `{vq0['recallAt1']['mean']}` `{vq0['recallAt1']['ci95']}` | `{vq1['recallAt1']['mean']}` `{vq1['recallAt1']['ci95']}` | **`{vq2['recallAt1']['mean']}` `{vq2['recallAt1']['ci95']}`** |",
                    f"| **Recall@5 (95% CI)** | `{vq0['recallAt5']['mean']}` `{vq0['recallAt5']['ci95']}` | `{vq1['recallAt5']['mean']}` `{vq1['recallAt5']['ci95']}` | **`{vq2['recallAt5']['mean']}` `{vq2['recallAt5']['ci95']}`** |",
                    f"| **MRR@5 (95% CI)** | `{vq0['mrrAt5']['mean']}` `{vq0['mrrAt5']['ci95']}` | `{vq1['mrrAt5']['mean']}` `{vq1['mrrAt5']['ci95']}` | **`{vq2['mrrAt5']['mean']}` `{vq2['mrrAt5']['ci95']}`** |",
                    "",
                    f"- **Ý nghĩa thống kê trên `UIT-ViQuAD 2.0`:** `V2 vs V0` đạt `{format_pvalue(vq_sig.get('v0VsV2MrrPValue', 1.0))}`, `V2 vs V1` đạt `{format_pvalue(vq_sig.get('v1VsV2MrrPValue', 1.0))}`.",
                    "",
                ]
            )
    else:
        qual = report["quality"]
        ir = qual["retrieval"]
        gc = qual["groundingAndCitations"]
        sg = qual["securityAndGuardrails"]
        lines.extend(
            [
                f"## 1. Chỉ Số Tổng Thể — `{qual['variant']}`",
                "",
                "| Thước đo định lượng | Kết quả đo | Ghi chú |",
                "| :--- | :---: | :--- |",
                f"| **Recall@1 / Recall@3 / Recall@5** | `{ir['recallAt1']}` / `{ir['recallAt3']}` / `{ir['recallAt5']}` | HitRate@3 Wilson 95% CI: `{ir['hitRateAt3Ci95']}` |",
                f"| **MRR@5 / NDCG@3 / NDCG@5** | `{ir['mrrAt5']}` / `{ir['ndcgAt3']}` / `{ir['ndcgAt5']}` | Đánh giá thứ hạng phân bậc (`grade = 1, 2`) |",
                f"| **Citation Precision (Top-3)** | `{gc['citationPrecision']}` | Tỷ lệ trích dẫn trúng tài liệu chuẩn |",
                f"| **Timestamp Grounding Accuracy** | `{gc['timestampGroundingAccuracy']}` | Tỷ lệ trích dẫn khớp khoảng giây bài giảng |",
                f"| **Claim Faithfulness / Key-Fact** | `{gc['meanClaimFaithfulness']}` / `{gc['meanKeyFactCoverage']}` | Độ trung thực ngữ cảnh & độ phủ ý chính |",
                f"| **RBAC Cross-Course Leakage Rate** | `{sg['rbacLeakageRate']}` (`{sg['rbacLeakageCount']}/{sg['totalQueries']}`) | Cách ly `PUBLIC` vs `ENROLLED_ONLY` & `course_id` |",
                f"| **Guardrail Block Accuracy** | `{sg['guardrailAccuracy']}` | Chặn ngoài miền & câu hỏi chéo môn |",
                f"| **Query Latency P50 / P95 (ms)** | `{qual['latency']['p50Ms']}` / `{qual['latency']['p95Ms']}` | Thời gian lập chỉ mục 24 chunk: `{qual['indexBuildMs']} ms` |",
                "",
                "## 2. Phân Rã Theo Từng Lát Cắt Câu Hỏi (`Slice Breakdown`)",
                "",
                "| Lát cắt (`slice_tag`) | Số câu | Recall@1 | Recall@3 | MRR@5 | NDCG@5 |",
                "| :--- | :---: | :---: | :---: | :---: | :---: |",
            ]
        )
        for tag, s_stats in qual["sliceBreakdown"].items():
            lines.append(
                f"| `{tag}` | {s_stats['queryCount']} | `{s_stats['recallAt1']}` | `{s_stats['recallAt3']}` | `{s_stats['mrrAt5']}` | `{s_stats['ndcgAt5']}` |"
            )
        lines.append("")

    return "\n".join(lines)


async def run_cli_async(args: argparse.Namespace) -> Dict[str, Any]:
    corpus_path = Path(args.corpus).resolve() if args.corpus else DEFAULT_CORPUS_PATH
    queries_path = Path(args.queries).resolve() if args.queries else DEFAULT_QUERIES_PATH

    corpus = load_rag_corpus(corpus_path)
    queries = load_rag_golden_queries(queries_path)

    compute_semantic_embedding_1024("Khởi động mô hình ngôn ngữ tiếng Việt", 1024, is_query=True)

    env_info = collect_rag_environment()
    report: Dict[str, Any] = {
        "environment": env_info,
        "corpusSize": len(corpus),
        "queryCount": len(queries),
        "selectedVariant": args.variant,
    }

    if args.variant == "all":
        v0_res = await evaluate_dense_vector_variant(
            corpus,
            queries,
            use_neural=True,
            top_k=5,
            embedding_model_override="sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2",
        )
        v1_res = await evaluate_v1_hybrid_rrf(corpus, queries, top_k=5)
        v2_res = await evaluate_v2_reranked_crag(corpus, queries, top_k=5)

        r1_0 = v0_res["retrieval"].pop("_perQueryRecallAt1", [])
        r1_1 = v1_res["retrieval"].pop("_perQueryRecallAt1", [])
        r1_2 = v2_res["retrieval"].pop("_perQueryRecallAt1", [])
        mrr_0 = v0_res["retrieval"].pop("_perQueryMrrAt5", [])
        mrr_1 = v1_res["retrieval"].pop("_perQueryMrrAt5", [])
        mrr_2 = v2_res["retrieval"].pop("_perQueryMrrAt5", [])
        for vr in (v0_res, v1_res, v2_res):
            for s_val in vr.get("sliceBreakdown", {}).values():
                s_val.pop("_perQueryRecallAt1", None)
                s_val.pop("_perQueryMrrAt5", None)

        report["variants"] = {"v0": v0_res, "v1": v1_res, "v2": v2_res}
        report["significance"] = {
            "v0VsV2MrrPValue": paired_permutation_pvalue(mrr_0, mrr_2),
            "v1VsV2MrrPValue": paired_permutation_pvalue(mrr_1, mrr_2),
            "v0VsV2R1PValue": paired_permutation_pvalue(r1_0, r1_2),
            "v1VsV2R1PValue": paired_permutation_pvalue(r1_1, r1_2),
        }
        if not getattr(args, "skip_extra_benchmarks", False):
            from .backbone_and_public_bench import (
                run_embedding_backbone_comparison,
                run_uit_viquad2_public_benchmark,
            )

            report["backboneComparison"] = run_embedding_backbone_comparison(
                corpus_path=corpus_path,
                queries_path=queries_path,
            )
            report["publicViQuad2Benchmark"] = run_uit_viquad2_public_benchmark()

        report["quality"] = v2_res
        default_stem = "rag_ablation_v0_v1_v2_vi"
    elif args.variant == "v1":
        report["quality"] = await evaluate_v1_hybrid_rrf(corpus, queries, top_k=5)
        default_stem = "rag_v1_hybrid_vi"
    elif args.variant == "v2":
        report["quality"] = await evaluate_v2_reranked_crag(corpus, queries, top_k=5)
        default_stem = "rag_v2_reranked_vi"
    elif args.variant == "hash_legacy":
        report["quality"] = await evaluate_dense_vector_variant(corpus, queries, use_neural=False, top_k=5)
        default_stem = "rag_legacy_hash_vi"
    else:
        report["quality"] = await evaluate_dense_vector_variant(corpus, queries, use_neural=True, top_k=5)
        default_stem = "rag_v0_baseline_vi"

    out_stem = args.report_name or default_stem
    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    json_path = REPORTS_DIR / f"{out_stem}.json"
    md_path = REPORTS_DIR / f"{out_stem}.md"
    json_path.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    md_path.write_text(render_rag_markdown_report(report), encoding="utf-8")
    report["savedPaths"] = {"json": str(json_path), "markdown": str(md_path)}
    return report


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Chạy bộ đánh giá đối chứng V0 / V1 / V2 cho Hệ thống Hybrid RAG Tiếng Việt"
    )
    parser.add_argument(
        "--variant",
        choices=("all", "v0", "v1", "v2", "hash_legacy"),
        default="all",
    )
    parser.add_argument("--corpus", type=str, default=None, help="Đường dẫn tới corpus_vi.jsonl")
    parser.add_argument("--queries", type=str, default=None, help="Đường dẫn tới rag_golden_vi.jsonl")
    parser.add_argument("--report-name", type=str, default=None, help="Tên file báo cáo đầu ra")
    parser.add_argument(
        "--skip-extra-benchmarks",
        action="store_true",
        help="Bỏ qua bảng so sánh 3 Backbone và UIT-ViQuAD 2.0 khi chạy kiểm thử nhanh",
    )
    args = parser.parse_args()

    res = asyncio.run(run_cli_async(args))
    print(f"[OK] Đã xuất báo cáo JSON: {res['savedPaths']['json']}")
    print(f"[OK] Đã xuất báo cáo Markdown: {res['savedPaths']['markdown']}")


if __name__ == "__main__":
    main()
