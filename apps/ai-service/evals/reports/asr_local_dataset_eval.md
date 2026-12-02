# Báo Cáo Đối Chứng Nhận Dạng Giọng Nói Bài Giảng Faster-Whisper (Multi-Tier & Dynamic Glossary)

- **Chế độ dữ liệu:** `REAL_LECTURE_DATASET`
- **Thời gian đo (UTC):** `2026-11-27T09:42:33.108743+00:00`
- **Hệ điều hành / Phần cứng:** `Windows-11-10.0.26300-SP0` · `CUDA`
- **Cơ chế Từ điển Ngữ cảnh:** `Dynamic Course-Scoped Glossary` (trích xuất tự động từ học liệu `corpus_vi.jsonl` / `knowledge_chunks`, không gán cứng đáp án)

## 1. Bảng Đối Chứng Tiến Hóa Mô Hình & Từ Điển Động

| Thước đo định lượng | `V0_WHISPER_BASE_UNPROMPTED` | `V1A_WHISPER_SMALL_UNPROMPTED` | `V1_WHISPER_SMALL_DYNAMIC_GLOSSARY_VAD` |
| :--- | :---: | :---: | :---: |
| **Corpus WER (↓)** | `0.65` | `0.475` | `0.375` |
| **Corpus CER (↓)** | `0.3298` | `0.2513` | `0.2042` |
| **Technical Term Recall (↑)** | `0.0` (`0/3`) | `0.0` (`0/3`) | `0.3333` (`1/3`) |
| **Real-Time Factor RTF (↓)** | `0.0397` (`25.21x`) | `0.0634` (`15.78x`) | `0.0759` (`13.18x`) |

## 2. Minh Chứng Gỡ Băng Từng Câu (`Baseline V0` vs Bản Mạnh Nhất)

| Mẫu kiểm thử | Văn bản gốc (`Reference`) | `V0` (`base` thô) | Bản nâng cấp tốt nhất |
| :--- | :--- | :--- | :--- |
| `P01_vi-asr-02` | Ở tầng hai, mô hình Cross-Encoder Reranker chấm điểm lại hai mươi đoạn văn bản để chống ảo giác. | Ở tầm 2, mua hình được Rosk Inc. Ranker, chám điểm là 2 mua động văn để chống vào giác. | **2. Mô hình Rosk Encoder Ranker, chấm điểm lại 20 động vang để chấm hiểu giác.** |
| `P01_vi-asr-03` | Đồ thị trạng thái LangGraph tự động viết lại câu truy vấn khi điểm ngữ cảnh thấp hơn ngưỡng chuẩn. | Cái độ thì chạy thái, lang breath, từ động biết lại câu kì vóng, khi đi mưa cảnh thấp hơn nướng chỗ. | **Đồ thị trạng thái LangGraph, từ động viết lại câu kỳ vóng khi đi mưa cạnh thấp hơn ngưỡng chuẩn.** |
