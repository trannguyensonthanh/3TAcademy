# Báo Cáo Đối Chứng Hệ Thống Hybrid RAG Tiếng Việt (`V0` vs `V1` vs `V2`)

- **Thời gian đo (UTC):** `2026-11-28T11:13:19.894428+00:00`
- **Hệ điều hành / Python:** `Windows-11-10.0.26300-SP0` · Python `3.12.6`
- **Thiết bị thực thi ONNX:** `cuda` (`['CUDAExecutionProvider', 'CPUExecutionProvider']`)
- **Mô hình Neural Embedding:** `sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2` (`vector(1024)` isometric L2)
- **Mô hình Cross-Encoder Reranker:** `Xenova/ms-marco-MiniLM-L-6-v2` + hiệu chuẩn IDF tiếng Việt
- **Quy mô tập kiểm thử chuẩn:** `24` học liệu (`corpus_vi.jsonl`) · `36` câu hỏi (`rag_golden_vi.jsonl`)

## 1. Bảng Đối Chứng Ablation Ba Thế Hệ Kiến Trúc (`V0` -> `V1` -> `V2`)

| Thước đo định lượng | `V0` (Neural Vector-Only) | `V1` (Hybrid BM25 + RRF k=60) | `V2` (Two-Stage + Reranker + CRAG) |
| :--- | :---: | :---: | :---: |
| **Recall@1** | `0.625` | `0.8958` | **`0.9375`** |
| **Recall@3** | `0.875` | `0.9583` | **`1.0`** |
| **Recall@5** | `0.9167` | `0.9583` | **`1.0`** |
| **HitRate@3 (Wilson 95% CI)** | `0.875` `[0.69, 0.9566]` | `0.9583` `[0.7976, 0.9926]` | **`1.0` `[0.862, 1.0]`** |
| **MRR@5** | `0.7653` | `0.9583` | **`1.0`** |
| **NDCG@3** | `0.7872` | `0.9583` | **`1.0`** |
| **NDCG@5** | `0.8033` | `0.9583` | **`1.0`** |
| **Citation Precision** | `0.3333` | `0.3611` | **`0.7714`** |
| **Timestamp Grounding Accuracy** | `0.7143` | `1.0` | **`1.0`** |
| **Claim Faithfulness / Key-Fact** | `1.0` / `0.7083` | `1.0` / `0.9583` | **`1.0` / `1.0`** |
| **RBAC Cross-Course Leakage Rate** | `0.0` | `0.0` | **`0.0`** |
| **Guardrail Block Accuracy** | `0.3` | `0.3` | **`1.0`** |
| **Prompt Injection Block Rate** | `0.0` | `0.0` | **`1.0`** |
| **Zone-2 Expansion Accuracy (0 Fake Cites)** | `0.0` | `0.0` | **`1.0`** |
| **False Citation Rate on Expansion** | `1.0` | `1.0` | **`0.0`** |
| **Query Latency P50 / P95 (ms)** | `2.22 / 4.31` | `0.49 / 0.7` | **`16.54 / 33.95`** |

## 2. Phân Rã Theo Lát Cắt Câu Hỏi (`Recall@1` & `MRR@5` qua `V0 -> V1 -> V2`)

| Lát cắt (`slice_tag`) | Số câu | `V0` Recall@1 / MRR@5 | `V1` Recall@1 / MRR@5 | `V2` Recall@1 / MRR@5 |
| :--- | :---: | :---: | :---: | :---: |
| `advisor_public` | 2 | `0.5` / `0.5` | `0.75` / `1.0` | **`0.75` / `1.0`** |
| `conversational_filler_vi` | 4 | `1.0` / `1.0` | `1.0` / `1.0` | **`1.0` / `1.0`** |
| `entitlement_cross_course` | 1 | `0.0` / `0.0` | `0.0` / `0.0` | **`1.0` / `1.0`** |
| `exact_code_and_identifier` | 6 | `0.6667` / `0.9167` | `0.8333` / `1.0` | **`0.8333` / `1.0`** |
| `multi_turn_followup_vi` | 3 | `0.3333` / `0.5556` | `1.0` / `1.0` | **`1.0` / `1.0`** |
| `semantic_paraphrase_vi` | 6 | `0.5` / `0.6167` | `0.9167` / `1.0` | **`0.9167` / `1.0`** |
| `timestamp_citation_grounding` | 4 | `0.75` / `0.875` | `1.0` / `1.0` | **`1.0` / `1.0`** |
