"""Kiểm thử Phần 3 & 4: Giải mã PyAV 16kHz, Cửa sổ RAG Video 48s, Điều phối Nền Kép & Tổng hợp 4 Trụ Cột `evals/run_all.py`."""

import asyncio
from pathlib import Path
import tempfile
import unittest
from unittest.mock import AsyncMock, MagicMock, patch
import wave
import numpy as np

from evals.run_all import inspect_local_dataset_coverage, run_master_summary
from src.api.routes.media_ai import (
    AsyncMaterialIngestRequest,
    AsyncVideoIngestRequest,
    get_media_ingest_job_status,
    ingest_lecture_material_async,
    ingest_lecture_video_async,
)
from src.live_copilot.asr_whisper import (
    build_fine_grained_transcript_windows,
    extract_pcm16k_wav,
)
from src.worker.tasks import process_live_recording


class _FakeDbTransaction:
    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False


class _FakeDbConn:
    def __init__(self) -> None:
        self.executed_queries: list[tuple[str, tuple]] = []

    async def fetchrow(self, query: str, *args):
        return {
            "id": args[0] if args else 10,
            "session_title": "Buổi 3: Tối ưu Hybrid RAG & pgvector HNSW",
            "description_md": "Kết hợp tsvector BM25 với pgvector HNSW qua công thức RRF.",
            "cohort_id": 2,
            "course_id": 1,
            "course_title": "Kỹ sư AI & RAG Thực chiến",
        }

    async def fetch(self, query: str, *args):
        return [{"content": "Tài liệu slide `pgvector`, `HNSW`, `Cross-Encoder`."}]

    async def fetchval(self, query: str, *args):
        return True

    async def execute(self, query: str, *args):
        self.executed_queries.append((query, args))
        return "OK"

    def transaction(self):
        return _FakeDbTransaction()


class _FakeAcquireCtx:
    def __init__(self, conn: _FakeDbConn) -> None:
        self.conn = conn

    async def __aenter__(self) -> _FakeDbConn:
        return self.conn

    async def __aexit__(self, exc_type, exc, tb):
        return False


class _FakeDbPool:
    def __init__(self, conn: _FakeDbConn) -> None:
        self.conn = conn

    def acquire(self) -> _FakeAcquireCtx:
        return _FakeAcquireCtx(self.conn)


class Part5LectureAsrAndMasterEvalTests(unittest.TestCase):
    def test_fine_grained_transcript_windows_preserve_exact_timestamps_and_overlap(self) -> None:
        segments = [
            {"startSec": i * 10.0, "endSec": (i + 1) * 10.0, "text": f"Đoạn giảng kỹ thuật số {i} về kiến trúc pgvector HNSW và tối ưu độ trễ truy vấn."}
            for i in range(12)
        ]
        windows = build_fine_grained_transcript_windows(segments, window_sec=48.0, overlap_sec=10.0)
        self.assertGreaterEqual(len(windows), 3)
        self.assertEqual(windows[0]["startSec"], 0.0)
        self.assertGreaterEqual(windows[0]["endSec"], 48.0)
        # Kiểm tra cửa sổ thứ 2 có gối đầu ngữ cảnh (bắt đầu trước hoặc bằng điểm kết thúc cửa sổ 1)
        self.assertLessEqual(windows[1]["startSec"], windows[0]["endSec"])

    def test_pyav_or_wav_16k_extraction_and_process_live_recording_indexes_fine_windows(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            wav_in = Path(td) / "lecture_sample.wav"
            wav_out = Path(td) / "decoded_16k.wav"
            sr = 24000
            samples = (0.2 * np.sin(2.0 * np.pi * 440.0 * np.linspace(0, 1.0, sr))).astype(np.float32)
            with wave.open(str(wav_in), "wb") as wf:
                wf.setnchannels(1)
                wf.setsampwidth(2)
                wf.setframerate(sr)
                wf.writeframes((samples * 32767.0).astype(np.int16).tobytes())

            self.assertTrue(extract_pcm16k_wav(wav_in, wav_out))
            self.assertTrue(wav_out.exists())

        fake_conn = _FakeDbConn()
        fake_pool = _FakeDbPool(fake_conn)
        fake_asr_result = {
            "engine": "FASTER_WHISPER_CUDA",
            "language": "vi",
            "vad": {"durationSec": 95.0},
            "segments": [
                {"startSec": 0.0, "endSec": 28.0, "text": "Hôm nay chúng ta phân tích cách chỉ mục HNSW trên pgvector tăng tốc truy vấn vector."},
                {"startSec": 28.0, "endSec": 56.0, "text": "Tiếp theo ta kết hợp tsvector BM25 với công thức RRF để bắt chính xác mã lỗi SQLSTATE."},
                {"startSec": 56.0, "endSec": 92.0, "text": "Cuối cùng dùng Cross-Encoder Reranker lọc lại Top 5 đoạn văn bản chuẩn xác nhất."},
            ],
            "fullText": "...",
            "vtt": "WEBVTT\n",
        }

        async def _run() -> None:
            with (
                patch("src.worker.tasks.get_db_pool", new=AsyncMock(return_value=fake_pool)),
                patch("src.worker.tasks.transcribe_media_pipeline", new=AsyncMock(return_value=fake_asr_result)),
            ):
                res = await process_live_recording({}, 10, "https://cdn.3t.vn/recordings/sess-10.mp4")
                self.assertEqual(res["status"], "PROCESSED")
                self.assertGreaterEqual(res["fine_windows_indexed"], 2)
                self.assertGreaterEqual(res["total_chunks_indexed"], 3)

                sql_texts = [q for q, _ in fake_conn.executed_queries]
                self.assertTrue(any("UPDATE class_sessions" in q for q in sql_texts))
                self.assertTrue(any("INSERT INTO knowledge_chunks" in q for q in sql_texts))

        asyncio.run(_run())

    def test_dual_mode_async_media_dispatch_and_bounded_semaphore_completion(self) -> None:
        async def _run() -> None:
            with (
                patch("src.api.routes.media_ai._try_enqueue_active_arq_worker", new=AsyncMock(return_value=None)),
                patch(
                    "src.api.routes.media_ai.process_live_recording",
                    new=AsyncMock(return_value={"status": "PROCESSED", "total_chunks_indexed": 4}),
                ),
                patch(
                    "src.api.routes.media_ai.ingest_session_material",
                    new=AsyncMock(return_value={"status": "INDEXED", "chunks_indexed": 3}),
                ),
            ):
                vid_job = await ingest_lecture_video_async(
                    AsyncVideoIngestRequest(sessionId=12, recordingUrl="https://cdn.3t.vn/s12.mp4")
                )
                self.assertEqual(vid_job["dispatchMode"], "LOCAL_BOUNDED_SEMAPHORE")

                mat_job = await ingest_lecture_material_async(
                    AsyncMaterialIngestRequest(sessionId=12, r2Key="sessions/12/slide.md", rawMarkdown="# Slide RAG")
                )
                self.assertEqual(mat_job["dispatchMode"], "LOCAL_BOUNDED_SEMAPHORE")

                await asyncio.sleep(0.08)
                vid_done = await get_media_ingest_job_status(vid_job["jobId"])
                mat_done = await get_media_ingest_job_status(mat_job["jobId"])
                self.assertEqual(vid_done["status"], "COMPLETED")
                self.assertEqual(mat_done["status"], "COMPLETED")

        asyncio.run(_run())

    def test_master_4_pillar_summary_and_dataset_coverage_diagnostics(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            empty_cov = inspect_local_dataset_coverage(Path(td))
            self.assertFalse(empty_cov["isStatisticallySufficient"])
            self.assertGreaterEqual(len(empty_cov["warningsVi"]), 2)

        master = run_master_summary(recompute=False)
        self.assertIn("hybridRag", master)
        self.assertIn("careerAi", master)
        self.assertIn("speechAsr", master)
        self.assertIn("proctoringCv", master)
        self.assertIn("datasetCoverageDiagnostics", master)
        self.assertTrue(Path(master["savedPaths"]["markdown"]).exists())


if __name__ == "__main__":
    unittest.main()
