"""Kiểm thử Tự động Phần B: Nâng cấp `multilingual-e5-large` 1024d, Hot-swap `BAAI/bge-m3`,
Multilingual Reranker `bge-reranker-v2-m3-int8`, Mở rộng RAG (`395 chunks × 180 queries` + `UIT-ViQuAD 2.0`)
và Mở rộng Recommender (`24 khóa CNTT × 90 hồ sơ người học`).
"""

from __future__ import annotations

import json
from pathlib import Path
import unittest

from fastembed import TextEmbedding

from src.rag.embedder import (
    _ensure_custom_onnx_models_registered,
    compute_semantic_embedding_1024,
    get_active_embedding_model_name,
    set_runtime_embedding_model,
)
from src.rag.reranker import get_active_reranker_model_name, rerank_candidates

SERVICE_ROOT = Path(__file__).resolve().parents[1]
REPORTS_DIR = SERVICE_ROOT / "evals" / "reports"


class PhaseBEmbedderRagAndRecEvalTests(unittest.TestCase):
    def test_default_e5_large_1024d_and_bge_m3_hotswap_registration(self) -> None:
        self.assertEqual(get_active_embedding_model_name(), "intfloat/multilingual-e5-large")
        self.assertEqual(get_active_reranker_model_name(), "BAAI/bge-reranker-v2-m3-int8")

        _ensure_custom_onnx_models_registered()
        supported = {m["model"].lower() for m in TextEmbedding.list_supported_models()}
        self.assertIn("baai/bge-m3", supported)
        self.assertIn("xenova/multilingual-e5-large", supported)

        vec_e5 = compute_semantic_embedding_1024("Tìm kiếm lai Hybrid RAG kết hợp pgvector và BM25", is_query=True)
        self.assertEqual(len(vec_e5), 1024)
        # Kiểm tra vector lấp đầy thực sự đủ 1024 chiều (không còn 640 số 0 đệm ở đuôi như MiniLM-384d)
        non_zero_tail = sum(1 for x in vec_e5[384:] if abs(x) > 1e-6)
        self.assertGreater(non_zero_tail, 600)

        # Kiểm chứng Hot-swap sang BAAI/bge-m3 hoạt động không lỗi
        try:
            set_runtime_embedding_model("BAAI/bge-m3")
            vec_bge = compute_semantic_embedding_1024("Kiến trúc Hybrid RAG tiếng Việt", is_query=True)
            self.assertEqual(len(vec_bge), 1024)
            non_zero_bge_tail = sum(1 for x in vec_bge[384:] if abs(x) > 1e-6)
            self.assertGreater(non_zero_bge_tail, 600)
        finally:
            set_runtime_embedding_model(None)

    def test_multilingual_cross_encoder_reranker_orders_vietnamese_technical_chunks(self) -> None:
        cands = [
            {
                "chunkId": 10,
                "title": "Công thức nấu phở bò",
                "content": "Hầm xương bò trong 6 giờ với quế hồi thảo quả.",
                "rrfScore": 0.016,
            },
            {
                "chunkId": 20,
                "title": "Thuật toán Reciprocal Rank Fusion",
                "content": "Reciprocal Rank Fusion (RRF) dùng hằng số làm mượt k = 60 để trộn bảng xếp hạng Dense HNSW và BM25.",
                "rrfScore": 0.016,
            },
        ]
        res = rerank_candidates("Tại sao thuật toán RRF dùng hằng số k = 60 khi trộn HNSW và BM25?", cands, top_k=2)
        self.assertEqual(res["backend"], "ONNX_CROSS_ENCODER_MULTILINGUAL")
        self.assertEqual(res["chunks"][0]["chunkId"], 20)

    def test_expanded_rag_and_recommender_reports_verified_metrics(self) -> None:
        rag_json = REPORTS_DIR / "rag_ablation_v0_v1_v2_vi.json"
        rec_json = REPORTS_DIR / "recommendation_ablation_v0_v1_v2_vi.json"
        self.assertTrue(rag_json.exists(), "Missing rag_ablation_v0_v1_v2_vi.json")
        self.assertTrue(rec_json.exists(), "Missing recommendation_ablation_v0_v1_v2_vi.json")

        rag = json.loads(rag_json.read_text(encoding="utf-8"))
        self.assertGreaterEqual(rag["corpusSize"], 350)
        self.assertEqual(rag["queryCount"], 180)
        self.assertEqual(len(rag["variants"]), 3)  # Khóa chặt 3 Version V0 -> V1 -> V2

        v0_ir = rag["variants"]["v0"]["retrieval"]
        v1_ir = rag["variants"]["v1"]["retrieval"]
        v2_ir = rag["variants"]["v2"]["retrieval"]
        self.assertGreater(v1_ir["mrrAt5"], v0_ir["mrrAt5"])
        self.assertGreaterEqual(v2_ir["mrrAt5"], v1_ir["mrrAt5"])
        self.assertEqual(rag["variants"]["v2"]["securityAndGuardrails"]["rbacLeakageRate"], 0.0)
        self.assertEqual(rag["variants"]["v2"]["securityAndGuardrails"]["promptInjectionBlockRate"], 1.0)

        # Kiểm tra bảng 3 Backbone & UIT-ViQuAD 2.0
        self.assertEqual(len(rag["backboneComparison"]["models"]), 3)
        self.assertGreaterEqual(rag["publicViQuad2Benchmark"]["answerableQueries"], 100)

        rec = json.loads(rec_json.read_text(encoding="utf-8"))
        self.assertEqual(rec["catalogSize"], 24)
        self.assertEqual(rec["caseCount"], 90)
        self.assertEqual(len(rec["variants"]), 3)  # Khóa chặt 3 Version V0 -> V1 -> V2
        rv0 = rec["variants"]["v0"]["metrics"]
        rv1 = rec["variants"]["v1"]["metrics"]
        rv2 = rec["variants"]["v2"]["metrics"]
        self.assertGreater(rv2["hitRateAt1"], rv0["hitRateAt1"])
        self.assertGreater(rv2["hitRateAt1"], rv1["hitRateAt1"])
        self.assertEqual(rv2["prerequisiteViolationRate"], 0.0)


if __name__ == "__main__":
    unittest.main()
