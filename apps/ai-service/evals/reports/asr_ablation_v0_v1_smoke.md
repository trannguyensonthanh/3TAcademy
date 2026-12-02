# Báo Cáo Đối Chứng Nhận Dạng Giọng Nói Bài Giảng Faster-Whisper (`V0` vs `V1`)

- **Chế độ dữ liệu:** `SMOKE_SPOKEN_TECH_WAV (5 file WAV bài giảng kỹ thuật 16kHz)`
- **Thời gian đo (UTC):** `2026-11-26T11:17:40.513529+00:00`
- **Hệ điều hành / Python:** `Windows-11-10.0.26300-SP0` · Python `3.12.6`
- **Kích thước model Whisper:** `base` (`FASTER_WHISPER_CPU`)

## 1. Bảng Đối Chứng Ablation: `V0 (Không mồi ngữ cảnh)` vs `V1 (Từ điển Thuật ngữ CNTT + VAD)`

| Thước đo định lượng | `V0` (Unprompted Baseline) | `V1` (IT Glossary Prompt + VAD) | Cải thiện (`V0 -> V1`) |
| :--- | :---: | :---: | :---: |
| **Corpus WER (Word Error Rate ↓)** | `0.3784` | **`0.0676`** | `-0.3108` |
| **Corpus CER (Character Error Rate ↓)** | `0.072` | **`0.014`** | `-0.0580` |
| **Technical Term Recall (↑)** | `0.25` (`5/20`) | **`0.95` (`19/20`)** | `+0.7000` |
| **Real-Time Factor (RTF ↓)** | `0.2043` (`4.9x` realtime) | **`0.2437` (`4.1x` realtime)** | — |
| **Clip Latency P50 / P95 (ms)** | `1298.46 / 2169.0` | **`1753.87 / 1862.63`** | Tổng audio: `36.59s` |

## 2. Minh Chứng Gỡ Băng Từng Câu (`V0` nghe nhầm từ đồng âm vs `V1` khôi phục chuẩn thuật ngữ)

| Mẫu kiểm thử | Văn bản gốc (`Reference`) | Kết quả `V0` (Unprompted) | Kết quả `V1` (IT Glossary + VAD) |
| :--- | :--- | :--- | :--- |
| `asr-rag-pgvector-01` | Stage 1 hybrid search combines pgvector HNSW cosine distance with FastAPI and PySpark streaming. | Stage 1 Hybrid Search Combines Vector H NSW Co-Sign Distance with Fast API and PIE Spark streaming. | **Stage 1 Hybrid Search Combines Vector HNSW cosine distance with FastAPI and PySpark streaming.** |
| `asr-backend-postgres-02` | An idempotent webhook in PostgreSQL uses unique transaction keys and row locking to prevent duplicate charges. | an i-them potent webhook in post-grasql uses unique transaction keys and role-locking to prevent duplicate charges | **And Idempotent Webhook in PostgreSQL uses unique transaction keys and role-locking to prevent duplicate charges.** |
| `asr-data-lakehouse-03` | Apache Kafka and PySpark structured streaming feed the Medallion Lakehouse tables on Apache Iceberg. | Apache Kafka and Pysbarc structured streaming feed the Medallion Lake House tables on Apache Iceberg. | **Apache Kafka and PySpark Structured Streaming Feed the Medallion Lakehouse tables on Apache Iceberg.** |
| `asr-python-asyncio-04` | FastAPI runs on a single Python asyncio event loop, so heavy tasks use ThreadPoolExecutor and Pydantic. | Fast API runs on a single Python Assync CEO event loop, so heavy tasks use ThreadBool executor and pedantic. | **FastAPI runs on a single Python asyncio event loop, so heavy tasks used ThreadPoolExecutor and Pydantic.** |
| `asr-agent-langgraph-05` | Our LangGraph agent runs reciprocal rank fusion and a cross-encoder reranker to verify citations. | Our LANG graph agent runs reciprocal rank fusion and across encoder rear-enker to verify citations. | **Our LangGraph agent runs Reciprocal Rank Fusion and a Cross-Encoder Reranker to verify citations.** |
