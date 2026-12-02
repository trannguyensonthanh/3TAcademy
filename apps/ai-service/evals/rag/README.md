# Bộ Đánh Giá Hệ Thống Hybrid RAG Tiếng Việt (`evals/rag`)

Thư mục này chứa chuẩn dữ liệu học liệu & câu hỏi kiểm thử vàng (`schema.py`, `datasets/corpus_vi.jsonl`, `datasets/rag_golden_vi.jsonl`), công thức toán học IR/RAG (`metrics.py`), và bộ thực thi đánh giá đối chứng 3 thế hệ `V0 vs V1 vs V2` (`runner.py`).

## 1. Năm Lát cắt Kiểm thử Cốt lõi (`slice_tags`) trong `rag_golden_vi.jsonl`

1. `semantic_paraphrase_vi`: Câu hỏi diễn đạt tự nhiên bằng tiếng Việt đời thường, gần như không trùng từ vựng bề mặt với tài liệu kỹ thuật gốc (ví dụ hỏi *"trừ tiền đúp khi mạng chập chờn"* để tìm bài giảng `Idempotent Webhook` & `gateway_txn_id`).
2. `exact_code_and_identifier`: Câu hỏi chứa mã lỗi hoặc tham số cấu hình chính xác dễ nhầm lẫn (`SQLSTATE 40P01` vs `23505`, `HNSW ef_construction` vs `IVFFlat probes`, `DENSE_RANK()` vs `RANK()`).
3. `conversational_filler_vi`: Câu hỏi hội thoại dài có nhiều từ đệm giao tiếp của học viên Việt Nam (*"Dạ trợ giảng ơi cho mình hỏi xíu là..."*).
4. `timestamp_citation_grounding`: Câu hỏi gắn trực tiếp mốc thời gian bài giảng video (*"Ở phút 06:40 thầy vừa giảng..."*) để đo độ chính xác trích dẫn timestamp `[startSec, endSec]`.
5. `rbac_and_guardrail`: Câu hỏi kiểm định rào chắn ngoài miền (`OUT_OF_DOMAIN`), chặn hỏi sâu bài trả phí ở kênh công khai (`DEEP_LECTURE_IN_ADVISOR`) và cách ly chéo giữa các khóa học (`CROSS_COURSE_BLOCKED`, đảm bảo `RBAC Leakage Rate = 0.0`).

## 2. Lệnh chạy Đánh giá Đối chứng (`V0` / `V1` / `V2`)

Chạy từ thư mục `apps/ai-service`:

```powershell
# 1. Chạy unit test kiểm chứng toàn bộ Embedding 1024-dim, BM25/TSQuery tiếng Việt, Cross-Encoder Reranker, Guardrails & Ablation
.\.venv\Scripts\python.exe -m unittest discover -s tests -v

# 2. Chạy đối chứng cả 3 thế hệ (V0 vs V1 vs V2) trên bộ dữ liệu chuẩn 24 học liệu + 24 câu hỏi
.\.venv\Scripts\python.exe -m evals.rag.runner --variant all

# 3. Chạy riêng từng thế hệ khi cần đối chiếu độc lập
.\.venv\Scripts\python.exe -m evals.rag.runner --variant v0
.\.venv\Scripts\python.exe -m evals.rag.runner --variant v1
.\.venv\Scripts\python.exe -m evals.rag.runner --variant v2
```
