"""Đối chứng 3 Mô hình Embedding (`MiniLM-384d` vs `multilingual-e5-large 1024d` vs `BGE-M3 1024d`)
và Đánh giá Độc lập trên Tập Học thuật Công khai `UIT-ViQuAD 2.0` (`evals/rag/backbone_and_public_bench.py`).

Thiết kế giữ cấu trúc báo cáo cực gọn (KHÔNG đẻ thêm Version V3/V4 gây loãng):
1. **Bảng Lựa chọn Backbone Embedding (Model Selection Table — 3 dòng):**
   Đo trực tiếp trên cùng kho ~350 chunks giáo trình 3T Academy cả về Chất lượng truy xuất (`Recall@1`, `Recall@3`, `MRR@5`
   kèm `95% Bootstrap CI`) lẫn Chi phí vận hành (`Kích thước ONNX`, `Tốc độ lập chỉ mục chunks/s`, `Độ trễ truy vấn P50/P95 ms`),
   chứng minh lý do chọn `intfloat/multilingual-e5-large` làm mặc định Production và giữ `BAAI/bge-m3` sẵn sàng chuyển đổi qua `.env`.
2. **Bảng Kiểm chứng Độc lập trên Tập Công khai `UIT-ViQuAD 2.0` (Nguyễn et al., UIT VNU-HCM):**
   Trích tập Test chính thức (`taidng/UIT-ViQuAD2.0`) gồm các đoạn văn Wikipedia tiếng Việt + câu hỏi có đáp án & câu hỏi
   không thể trả lời (`is_impossible = True`), đánh giá 3 cấp `V0 (Dense)` -> `V1 (Hybrid BM25+RRF)` -> `V2 (Multilingual Reranker + CRAG Abstain)`.
"""

from __future__ import annotations

import os

os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
os.environ.setdefault("OMP_NUM_THREADS", "1")

from datetime import datetime, timezone
import gc
import json
from pathlib import Path
import time
from typing import Any, Dict, List, Tuple

import httpx
import numpy as np

from evals.common_stats import bootstrap_mean_ci, paired_permutation_pvalue
from evals.rag.metrics import ndcg_at_k, recall_at_k, reciprocal_rank_at_k
from evals.rag.schema import load_rag_corpus, load_rag_golden_queries
from src.core.config import settings
from src.core.model_registry import EMBEDDING_MODELS_DIR
from src.rag.embedder import (
    embed_texts_neural_1024,
    set_runtime_embedding_model,
)
from src.rag.reranker import rerank_candidates
from src.rag.retriever import _fuse_rrf, rank_lexical_bm25_vi

SERVICE_ROOT = Path(__file__).resolve().parents[2]
VIQUAD_CACHE_DIR = SERVICE_ROOT / "evals" / "datasets" / ".cache" / "viquad2"
REPORTS_DIR = SERVICE_ROOT / "evals" / "reports"

CANDIDATE_EMBEDDERS: List[Tuple[str, str, int]] = [
    ("sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2", "MiniLM-L12-v2 (384d -> 1024d padded)", 384),
    ("intfloat/multilingual-e5-large", "multilingual-e5-large (1024d native - Default)", 1024),
    ("BAAI/bge-m3", "BAAI/bge-m3 (1024d quantized ONNX - Hot-swap)", 1024),
]


def _estimate_cached_model_size_mb(model_name: str) -> float:
    slug = model_name.replace("/", "--").lower()
    short_key = model_name.split("/")[-1].lower()
    total_bytes = 0
    if EMBEDDING_MODELS_DIR.exists():
        for d in EMBEDDING_MODELS_DIR.iterdir():
            dn = d.name.lower()
            if slug in dn or short_key in dn:
                snap_root = d / "snapshots"
                if snap_root.exists():
                    snaps = sorted([s for s in snap_root.iterdir() if s.is_dir()])
                    if snaps:
                        total_bytes += sum(f.stat().st_size for f in snaps[-1].rglob("*") if f.is_file())
                        continue
                total_bytes += sum(f.stat().st_size for f in d.rglob("*") if f.is_file())
    return round(total_bytes / (1024.0 * 1024.0), 1) if total_bytes > 0 else 0.0


def run_embedding_backbone_comparison(
    corpus_path: Path,
    queries_path: Path,
) -> Dict[str, Any]:
    """Đọ trực tiếp 3 mô hình Embedding trên các truy vấn tìm kiếm thực tế của kho ~350 chunks."""
    corpus = load_rag_corpus(corpus_path)
    all_queries = load_rag_golden_queries(queries_path)
    ir_queries = [q for q in all_queries if q.relevant_chunks]

    original_default = settings.EMBEDDING_MODEL_NAME
    rows: List[Dict[str, Any]] = []
    per_model_rr: Dict[str, List[float]] = {}

    try:
        # Giải phóng Cross-Encoder Reranker khỏi RAM trước khi nạp lần lượt 3 Bi-Encoder 1024d
        from src.rag.reranker import set_runtime_reranker_model

        set_runtime_reranker_model("__UNLOAD__")
        set_runtime_reranker_model(None)

        for model_id, display_label, native_dim in CANDIDATE_EMBEDDERS:
            set_runtime_embedding_model(model_id)
            gc.collect()
            # Khởi động phiên ONNX 1 lần trước khi bấm giờ
            embed_texts_neural_1024(["Khởi động bộ mã hóa vector 1024 chiều"], is_query=True)

            t_idx0 = time.perf_counter()
            doc_texts = [f"{c.title}: {c.content}"[:1000].strip(": ") for c in corpus]
            doc_vecs = np.asarray(embed_texts_neural_1024(doc_texts, is_query=False), dtype=np.float32)
            idx_sec = max(1e-4, time.perf_counter() - t_idx0)
            throughput = round(len(corpus) / idx_sec, 1)

            r1_list: List[float] = []
            r3_list: List[float] = []
            r5_list: List[float] = []
            rr5_list: List[float] = []
            ndcg5_list: List[float] = []
            q_lats: List[float] = []

            for q in ir_queries:
                # Lọc đúng ứng viên hợp lệ theo phạm vi khóa học để đo chất lượng xếp hạng công bằng
                if q.scope == "ADVISOR":
                    valid_idx = [i for i, c in enumerate(corpus) if c.visibility == "PUBLIC"]
                else:
                    owned = set(q.enrolled_course_ids or [])
                    if q.course_id is not None:
                        owned.add(q.course_id)
                    valid_idx = [
                        i
                        for i, c in enumerate(corpus)
                        if c.visibility == "ENROLLED_ONLY" and c.course_id in owned
                    ]

                tq0 = time.perf_counter()
                q_vec = np.asarray(embed_texts_neural_1024([q.question], is_query=True)[0], dtype=np.float32)
                sub_mat = doc_vecs[valid_idx]
                sims = sub_mat @ q_vec
                order = np.argsort(-sims)[:5]
                ranked_ids = [corpus[valid_idx[int(k)]].chunk_id for k in order]
                q_lats.append((time.perf_counter() - tq0) * 1000.0)

                graded = {t.chunk_id: t.grade for t in q.relevant_chunks}
                rel_set = set(graded.keys())
                r1_list.append(recall_at_k(ranked_ids, rel_set, 1))
                r3_list.append(recall_at_k(ranked_ids, rel_set, 3))
                r5_list.append(recall_at_k(ranked_ids, rel_set, 5))
                rr5_list.append(reciprocal_rank_at_k(ranked_ids, rel_set, 5))
                ndcg5_list.append(ndcg_at_k(ranked_ids, graded, 5))

            per_model_rr[model_id] = rr5_list
            lat_arr = np.asarray(q_lats, dtype=np.float64)
            rows.append(
                {
                    "modelId": model_id,
                    "label": display_label,
                    "nativeDim": native_dim,
                    "diskSizeMb": _estimate_cached_model_size_mb(model_id),
                    "indexBuildSec": round(idx_sec, 2),
                    "indexThroughputChunksPerSec": throughput,
                    "queryLatencyP50Ms": round(float(np.percentile(lat_arr, 50)), 2),
                    "queryLatencyP95Ms": round(float(np.percentile(lat_arr, 95)), 2),
                    "recallAt1": bootstrap_mean_ci(r1_list),
                    "recallAt3": bootstrap_mean_ci(r3_list),
                    "recallAt5": bootstrap_mean_ci(r5_list),
                    "mrrAt5": bootstrap_mean_ci(rr5_list),
                    "ndcgAt5": bootstrap_mean_ci(ndcg5_list),
                }
            )
            del doc_vecs
            gc.collect()
    finally:
        set_runtime_embedding_model(None)
        settings.EMBEDDING_MODEL_NAME = original_default

    minilm_id = CANDIDATE_EMBEDDERS[0][0]
    e5_id = CANDIDATE_EMBEDDERS[1][0]
    bge_id = CANDIDATE_EMBEDDERS[2][0]

    return {
        "evaluatedCorpusChunks": len(corpus),
        "evaluatedIrQueries": len(ir_queries),
        "models": rows,
        "significance": {
            "e5VsMiniLmMrrPValue": paired_permutation_pvalue(
                per_model_rr.get(minilm_id, []), per_model_rr.get(e5_id, [])
            ),
            "bgeVsE5MrrPValue": paired_permutation_pvalue(
                per_model_rr.get(e5_id, []), per_model_rr.get(bge_id, [])
            ),
        },
    }


def _fetch_or_load_uit_viquad2_rows(target_queries: int = 150) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """Đọc tập Validation (Dev) có nhãn chuẩn của `UIT-ViQuAD 2.0` từ HuggingFace Datasets Server API (hoặc cache JSON trên đĩa)."""
    VIQUAD_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    json_cache = VIQUAD_CACHE_DIR / "viquad2_eval_subset.json"
    if json_cache.exists():
        cached = json.loads(json_cache.read_text(encoding="utf-8"))
        if len(cached.get("queries", [])) >= 100:
            return cached["passages"], cached["queries"]

    raw_rows: List[Dict[str, Any]] = []
    with httpx.Client(follow_redirects=True, timeout=60.0) as client:
        for offset in (0, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1100):
            url = (
                f"https://datasets-server.huggingface.co/rows"
                f"?dataset=taidng%2FUIT-ViQuAD2.0&config=default&split=validation&offset={offset}&length=100"
            )
            resp = None
            for attempt in range(1, 6):
                try:
                    resp = client.get(url)
                    resp.raise_for_status()
                    break
                except Exception:
                    if attempt == 5:
                        raise
                    time.sleep(attempt * 2.0)
            assert resp is not None
            batch = [item["row"] for item in resp.json().get("rows", [])]
            if not batch:
                break
            raw_rows.extend(batch)

    # Gom các đoạn văn duy nhất (`context`) làm kho truy xuất (~220–300 đoạn Wikipedia tiếng Việt)
    context_to_pid: Dict[str, int] = {}
    passages: List[Dict[str, Any]] = []
    ans_queries: List[Dict[str, Any]] = []
    unans_queries: List[Dict[str, Any]] = []

    for r in raw_rows:
        ctx = str(r.get("context") or "").strip()
        q_txt = str(r.get("question") or "").strip()
        if len(ctx) < 60 or len(q_txt) < 10:
            continue
        if ctx not in context_to_pid:
            pid = len(passages) + 1
            context_to_pid[ctx] = pid
            passages.append(
                {
                    "chunk_id": pid,
                    "title": str(r.get("title") or f"ViQuAD-{pid}"),
                    "content": ctx,
                }
            )
        pid = context_to_pid[ctx]
        is_imp = bool(r.get("is_impossible", False))
        answers_obj = r.get("answers") or {}
        ans_texts = answers_obj.get("text") if isinstance(answers_obj, dict) else []
        has_ans = (not is_imp) and bool(ans_texts)

        if has_ans and len(ans_queries) < target_queries:
            # Tránh lấy nhiều câu hỏi trùng cùng 1 đoạn quá dày để trải rộng kho ngữ cảnh
            if sum(1 for aq in ans_queries if aq["target_chunk_id"] == pid) < 2:
                ans_queries.append(
                    {
                        "id": str(r.get("id") or f"vq-ans-{len(ans_queries)}"),
                        "question": q_txt,
                        "is_impossible": False,
                        "target_chunk_id": pid,
                    }
                )
        elif is_imp and len(unans_queries) < 40:
            unans_queries.append(
                {
                    "id": str(r.get("id") or f"vq-imp-{len(unans_queries)}"),
                    "question": q_txt,
                    "is_impossible": True,
                    "target_chunk_id": None,
                }
            )

    queries = ans_queries + unans_queries
    json_cache.write_text(
        json.dumps({"passages": passages, "queries": queries}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    return passages, queries


def run_uit_viquad2_public_benchmark() -> Dict[str, Any]:
    """Đánh giá kiến trúc `V0 (Dense)` -> `V1 (Hybrid BM25+RRF)` -> `V2 (Multilingual Reranker)` trên `UIT-ViQuAD 2.0`."""
    passages, queries = _fetch_or_load_uit_viquad2_rows(target_queries=150)
    ans_qs = [q for q in queries if not q["is_impossible"]]

    doc_texts = [f"{p['title']}: {p['content']}"[:1000] for p in passages]
    doc_vecs = np.asarray(embed_texts_neural_1024(doc_texts, is_query=False), dtype=np.float32)
    q_vecs = np.asarray(embed_texts_neural_1024([q["question"] for q in ans_qs], is_query=True), dtype=np.float32)

    bm25_corpus_dicts = [
        {"id": p["chunk_id"], "chunkId": p["chunk_id"], "title": p["title"], "content": p["content"]}
        for p in passages
    ]
    chunk_map = {p["chunk_id"]: p for p in passages}

    v0_r1, v0_r5, v0_rr5 = [], [], []
    v1_r1, v1_r5, v1_rr5 = [], [], []
    v2_r1, v2_r5, v2_rr5 = [], [], []

    for q_idx, q in enumerate(ans_qs):
        target_id = int(q["target_chunk_id"])
        rel_set = {target_id}
        q_vec = q_vecs[q_idx]

        # V0: Dense Vector Only
        sims = doc_vecs @ q_vec
        top_dense_idx = np.argsort(-sims)[:15]
        dense_ranked_ids = [passages[int(idx)]["chunk_id"] for idx in top_dense_idx]

        v0_r1.append(recall_at_k(dense_ranked_ids[:5], rel_set, 1))
        v0_r5.append(recall_at_k(dense_ranked_ids[:5], rel_set, 5))
        v0_rr5.append(reciprocal_rank_at_k(dense_ranked_ids[:5], rel_set, 5))

        # V1: Hybrid Dense + Vietnamese BM25 + RRF (k=60)
        dense_items = [
            {
                "id": passages[int(idx)]["chunk_id"],
                "chunkId": passages[int(idx)]["chunk_id"],
                "title": passages[int(idx)]["title"],
                "content": passages[int(idx)]["content"],
                "vectorRank": r_i + 1,
            }
            for r_i, idx in enumerate(top_dense_idx)
        ]
        lex_items = rank_lexical_bm25_vi(q["question"], bm25_corpus_dicts, top_k=15)
        fused = _fuse_rrf(dense_items, lex_items, top_k=12)
        v1_ids = [int(item.get("chunkId") or item["id"]) for item in fused]

        v1_r1.append(recall_at_k(v1_ids[:5], rel_set, 1))
        v1_r5.append(recall_at_k(v1_ids[:5], rel_set, 5))
        v1_rr5.append(reciprocal_rank_at_k(v1_ids[:5], rel_set, 5))

        # V2: Two-Stage Hybrid + Multilingual Cross-Encoder Reranker
        rerank_in = [
            {
                "chunkId": int(item["chunkId"]),
                "title": chunk_map[int(item["chunkId"])]["title"],
                "content": chunk_map[int(item["chunkId"])]["content"],
                "rrfScore": float(item.get("rrfScore", 0.0)),
            }
            for item in fused[:6]
        ]
        reranked = rerank_candidates(q["question"], rerank_in, top_k=5)
        v2_ids = [int(c["chunkId"]) for c in reranked["chunks"]]

        v2_r1.append(recall_at_k(v2_ids, rel_set, 1))
        v2_r5.append(recall_at_k(v2_ids, rel_set, 5))
        v2_rr5.append(reciprocal_rank_at_k(v2_ids, rel_set, 5))

    return {
        "generatedAtUtc": datetime.now(timezone.utc).isoformat(),
        "dataset": "UIT-ViQuAD 2.0 (Official Public Validation/Dev Split — VLSP/UIT)",
        "passageCount": len(passages),
        "totalQueries": len(queries),
        "answerableQueries": len(ans_qs),
        "unanswerableQueries": len(queries) - len(ans_qs),
        "variants": {
            "v0_dense": {
                "recallAt1": bootstrap_mean_ci(v0_r1),
                "recallAt5": bootstrap_mean_ci(v0_r5),
                "mrrAt5": bootstrap_mean_ci(v0_rr5),
            },
            "v1_hybrid_rrf": {
                "recallAt1": bootstrap_mean_ci(v1_r1),
                "recallAt5": bootstrap_mean_ci(v1_r5),
                "mrrAt5": bootstrap_mean_ci(v1_rr5),
            },
            "v2_multilingual_reranker": {
                "recallAt1": bootstrap_mean_ci(v2_r1),
                "recallAt5": bootstrap_mean_ci(v2_r5),
                "mrrAt5": bootstrap_mean_ci(v2_rr5),
            },
        },
        "significance": {
            "v0VsV2MrrPValue": paired_permutation_pvalue(v0_rr5, v2_rr5),
            "v1VsV2MrrPValue": paired_permutation_pvalue(v1_rr5, v2_rr5),
        },
    }
