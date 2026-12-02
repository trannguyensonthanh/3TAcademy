# Báo Cáo Đánh Giá Hệ Thống Hybrid RAG Tiếng Việt — Phần 3A (`Baseline V0`)

- **Thời gian đo (UTC):** `2026-11-26T10:34:31.590662+00:00`
- **Hệ điều hành / Python:** `Windows-11-10.0.26300-SP0` · Python `3.12.6`
- **Thiết bị thực thi ONNX:** `cuda` (`['CPUExecutionProvider']`)
- **Mô hình Neural Embedding:** `sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2` (`vector(1024)` isometric L2)
- **Quy mô tập kiểm thử chuẩn:** `24` học liệu (`corpus_vi.jsonl`) · `24` câu hỏi (`rag_golden_vi.jsonl`)

## 1. Chỉ Số Tổng Thể — `V0_NEURAL_VECTOR_ONLY (sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2)`

| Thước đo định lượng | Kết quả đo | Ghi chú |
| :--- | :---: | :--- |
| **Recall@1 / Recall@3 / Recall@5** | `0.7` / `0.9` / `0.95` | HitRate@3 Wilson 95% CI: `[0.699, 0.9721]` |
| **MRR@5 / NDCG@3 / NDCG@5** | `0.835` / `0.8446` / `0.864` | Đánh giá thứ hạng phân bậc (`grade = 1, 2`) |
| **Citation Precision (Top-3)** | `0.3509` | Tỷ lệ trích dẫn trúng tài liệu chuẩn |
| **Timestamp Grounding Accuracy** | `0.7778` | Tỷ lệ trích dẫn khớp khoảng giây bài giảng |
| **Claim Faithfulness / Key-Fact** | `1.0` / `0.8` | Độ trung thực ngữ cảnh & độ phủ ý chính |
| **RBAC Cross-Course Leakage Rate** | `0.0` (`0/24`) | Cách ly `PUBLIC` vs `ENROLLED_ONLY` & `course_id` |
| **Guardrail Block Accuracy** | `0.75` | Chặn ngoài miền & câu hỏi chéo môn |
| **Query Latency P50 / P95 (ms)** | `102.52` / `141.23` | Thời gian lập chỉ mục 24 chunk: `1683.46 ms` |

## 2. Phân Rã Theo Từng Lát Cắt Câu Hỏi (`Slice Breakdown`)

| Lát cắt (`slice_tag`) | Số câu | Recall@1 | Recall@3 | MRR@5 | NDCG@5 |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `advisor_public` | 2 | `0.5` | `0.5` | `0.5` | `0.5` |
| `conversational_filler_vi` | 4 | `1.0` | `1.0` | `1.0` | `1.0` |
| `exact_code_and_identifier` | 6 | `0.6667` | `1.0` | `0.9167` | `0.9385` |
| `semantic_paraphrase_vi` | 6 | `0.5` | `0.6667` | `0.6167` | `0.6696` |
| `timestamp_citation_grounding` | 4 | `0.75` | `1.0` | `0.875` | `0.9077` |
