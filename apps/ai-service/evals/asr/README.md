# Bộ Đánh Giá Nhận Dạng Giọng Nói Bài Giảng Faster-Whisper (`evals/asr`)

Thư mục này chứa chuẩn dữ liệu âm thanh kiểm thử (`schema.py`), công thức đo `WER`, `CER`, `Technical Term Recall` và `RTF` (`metrics.py`), cùng bộ chạy đối chứng tự động `V0 vs V1` (`runner.py`).

## 1. Cấu trúc dữ liệu đầu vào (`asr_manifest.jsonl`)

```json
{
  "sample_id": "lecture-vi-rag-01",
  "audio_path": "audio/buoi_03_rrf.wav",
  "language": "vi",
  "reference_text": "Ở giai đoạn một, hệ thống kết hợp pgvector HNSW và thuật toán Reciprocal Rank Fusion trên PostgreSQL.",
  "technical_terms": ["pgvector", "HNSW", "Reciprocal Rank Fusion", "PostgreSQL"],
  "slice_tags": ["vi_code_switching", "rag_and_ai"]
}
```

## 2. Lệnh chạy Đánh giá Đối chứng (`V0` vs `V1`)

Chạy từ thư mục `apps/ai-service`:

```powershell
# 1. Chạy unit test kiểm chứng WER/CER, Acoustic VAD, Career AI Structured JSON và Faster-Whisper V0 vs V1
.\.venv\Scripts\python.exe -m unittest discover -s tests -v

# 2. Chạy đối chứng V0 (Unprompted) vs V1 (IT Glossary + VAD) trên tập âm thanh WAV 16kHz thật
.\.venv\Scripts\python.exe -m evals.asr.runner --mode smoke --variant all

# 3. Chạy trên bộ ghi âm bài giảng tiếng Việt thực tế (sau khi thu mẫu)
.\.venv\Scripts\python.exe -m evals.asr.runner --mode dataset --manifest path/to/asr_manifest.jsonl --variant all --report-name asr_ablation_real_vi
```
