# Dịch vụ Trí tuệ Nhân tạo (`apps/ai-service`)

Dịch vụ AI nội bộ của hệ thống **3T EduTech**, xây dựng bằng **Python 3.12** và **FastAPI**, giao tiếp riêng với `apps/api` qua khóa xác thực `X-Internal-Key`.

## Các khối xử lý chính
- **Truy xuất và hỏi đáp học liệu (`src/rag/`):** Kết hợp tìm kiếm ngữ nghĩa `pgvector` HNSW (vector 1024 chiều từ `MiniLM-L12-v2` ONNX), tìm kiếm từ khóa `tsvector`, hợp nhất thứ hạng `RRF`, xếp hạng lại `Cross-Encoder` và điều phối sinh câu trả lời kèm trích dẫn phút-giây video hoặc số trang tài liệu.
- **Gợi ý khóa học và phân tích tiến độ (`src/recommendation/`, `src/analytics/`):** Chấm điểm gợi ý khóa học theo mục tiêu, khoảng trống kỹ năng, điều kiện tiên quyết và lịch sử tương tác; đánh giá sớm nguy cơ bỏ học kèm giải thích nguyên nhân.
- **Hồ sơ nghề nghiệp và khảo thí (`src/career/`, `src/proctoring_cv/`, `src/live_copilot/`):** Bóc tách CV PDF hai cột bằng `PyMuPDF`, rà soát độ khớp JD và phỏng vấn giọng nói 2 vòng (`edge-tts`); nhận dạng lời giảng `Faster-Whisper`; giám sát thi qua webcam thời gian thực (`MediaPipe` + `YOLO ONNX`).
- **Đánh giá thực nghiệm (`evals/`):** Bộ tập dữ liệu kiểm chuẩn và kịch bản đo lường chất lượng độc lập cho 6 bài toán AI trong hệ thống.

## Khởi chạy và kiểm thử cục bộ

```bash
python -m venv .venv
# Windows PowerShell: .\.venv\Scripts\Activate.ps1
# Linux / macOS: source .venv/bin/activate
pip install -e .

# Khởi động dịch vụ tại cổng 8000
uvicorn src.main:app --host 127.0.0.1 --port 8000 --reload

# Chạy kiểm thử đơn vị và kịch bản đánh giá thực nghiệm
pytest
python -m evals.run_all
```
