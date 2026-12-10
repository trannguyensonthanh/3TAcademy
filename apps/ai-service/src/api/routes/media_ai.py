"""Router API xử lý Media Bài giảng: Phiên âm giọng nói (ASR) + Cắt chương + Điều phối Nền Kép (`ARQ` / `Bounded GPU Semaphore`)."""

import asyncio
from collections import OrderedDict
from datetime import datetime, timezone
from typing import Any, Callable, Coroutine, Dict, Optional
import uuid
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from ...core.config import settings
from ...core.logging import logger
from ...core.security import verify_internal_api_key
from ...live_copilot.asr_whisper import (
    build_fine_grained_transcript_windows,
    transcribe_media_pipeline,
)
from ...live_copilot.topic_segmenter import (
    segment_topics_cosine_shift,
    summarize_extractive_mmr,
)
from ...worker.tasks import ingest_session_material, process_live_recording

media_router = APIRouter(
    prefix="/api/v1/ai/media",
    tags=["Speech ASR (Faster-Whisper GPU) & Async Lecture Ingestion"],
    dependencies=[Depends(verify_internal_api_key)],
)

# Khóa giới hạn tuần tự tối đa 1 tác vụ bóc tách Video/Embedding chạy ngầm cùng lúc trên 1 tiến trình
# để bảo vệ tuyệt đối bộ nhớ VRAM 4GB (RTX 3050) không bao giờ bị tràn OOM khi nhiều giảng viên upload liền nhau.
_gpu_media_semaphore = asyncio.Semaphore(1)
_doc_media_semaphore = asyncio.Semaphore(2)
_media_jobs_registry: "OrderedDict[str, Dict[str, Any]]" = OrderedDict()
_background_task_refs: set[asyncio.Task[Any]] = set()


def _record_job_state(job_id: str, patch_data: Dict[str, Any]) -> Dict[str, Any]:
    existing = _media_jobs_registry.get(job_id) or {"jobId": job_id}
    updated = {
        **existing,
        **patch_data,
        "updatedAtUtc": datetime.now(timezone.utc).isoformat(),
    }
    _media_jobs_registry[job_id] = updated
    _media_jobs_registry.move_to_end(job_id)
    while len(_media_jobs_registry) > 128:
        _media_jobs_registry.popitem(last=False)
    return updated


async def _try_enqueue_active_arq_worker(func_name: str, *args: Any) -> Optional[str]:
    """Kiểm tra xem có tiến trình ARQ Worker đang sống trên Redis không (`arq:health-check`).
    Nếu có worker đang lắng nghe -> đẩy vào ARQ Queue; nếu không có -> trả `None` để chạy ngầm nội bộ an toàn.
    """
    try:
        import redis.asyncio as aioredis
        from arq import create_pool
        from arq.connections import RedisSettings

        r_client = aioredis.from_url(settings.REDIS_URL, socket_connect_timeout=0.6, socket_timeout=0.6)
        try:
            hc_keys = await r_client.keys("arq:health-check*")
        finally:
            await r_client.aclose()

        if not hc_keys:
            return None

        arq_pool = await create_pool(RedisSettings.from_dsn(settings.REDIS_URL))
        try:
            job = await arq_pool.enqueue_job(func_name, *args)
            return job.job_id if job else None
        finally:
            await arq_pool.aclose()
    except Exception:
        return None


def _schedule_bounded_local_job(
    job_id: str,
    coro_factory: Callable[[], Coroutine[Any, Any, Dict[str, Any]]],
    sem: Optional[asyncio.Semaphore] = None,
) -> None:
    target_sem = sem or _gpu_media_semaphore

    async def _runner() -> None:
        async with target_sem:
            _record_job_state(job_id, {"status": "RUNNING"})
            try:
                result = await coro_factory()
                _record_job_state(job_id, {"status": "COMPLETED", "result": result})
            except Exception as exc:
                logger.warning("Background media ingestion job failed", job_id=job_id, error=str(exc))
                _record_job_state(job_id, {"status": "FAILED", "error": str(exc)})

    task = asyncio.create_task(_runner())
    _background_task_refs.add(task)
    task.add_done_callback(_background_task_refs.discard)


class TranscribeSummarizeRequest(BaseModel):
    """Schema yêu cầu phiên âm đồng bộ, tạo phụ đề WebVTT, phân chương và tóm tắt bài giảng."""

    mediaPath: Optional[str] = None
    mediaBase64: Optional[str] = None
    mediaExt: str = Field(default=".mp4")
    transcriptText: Optional[str] = None
    language: str = Field(default="vi")
    domainGlossary: Optional[str] = None
    maxSummarySentences: int = Field(default=4, ge=1, le=10)


class AsyncVideoIngestRequest(BaseModel):
    sessionId: int = Field(..., gt=0)
    recordingUrl: str = Field(default="")
    mediaBase64: Optional[str] = None
    mediaExt: str = Field(default=".mp4")
    transcriptHint: Optional[str] = None


class AsyncMaterialIngestRequest(BaseModel):
    sessionId: int = Field(..., gt=0)
    r2Key: str = Field(default="")
    rawMarkdown: str = Field(default="")
    pdfBase64: Optional[str] = None
    attachmentId: Optional[int] = None


@media_router.post("/transcribe-and-summarize")
async def transcribe_and_summarize(req: TranscribeSummarizeRequest):
    """Chạy trọn bộ pipeline ASR -> Auto-Chapters (Cosine-Shift) -> Extractive Summary (MMR) + Fine Windows."""
    asr_res = await transcribe_media_pipeline(
        media_path=req.mediaPath,
        transcript_hint=req.transcriptText,
        language=req.language,
        domain_glossary=req.domainGlossary,
        media_base64=req.mediaBase64,
        media_ext=req.mediaExt,
    )
    segments = asr_res["segments"]
    chapters = segment_topics_cosine_shift(segments)
    mmr_summary = summarize_extractive_mmr(segments, max_sentences=req.maxSummarySentences)
    fine_windows = build_fine_grained_transcript_windows(segments, window_sec=30.0, overlap_sec=7.0)

    return {
        "asrEngine": asr_res["engine"],
        "language": asr_res["language"],
        "vad": asr_res["vad"],
        "segments": segments,
        "fineWindows": fine_windows,
        "vtt": asr_res["vtt"],
        "autoChapters": chapters,
        "extractiveSummary": mmr_summary,
    }


@media_router.post("/ingest-video-async", status_code=202)
async def ingest_lecture_video_async(req: AsyncVideoIngestRequest):
    """Tiếp nhận bất đồng bộ (`202 Accepted` tức thì) tác vụ gỡ băng Faster-Whisper + nạp RAG cho video bài giảng mới."""
    if not (req.recordingUrl.strip() or (req.mediaBase64 and req.mediaBase64.strip()) or (req.transcriptHint and req.transcriptHint.strip())):
        raise HTTPException(status_code=400, detail="Cần cung cấp recordingUrl, mediaBase64 hoặc transcriptHint")

    # Chỉ đẩy qua ARQ nếu không truyền khối mediaBase64 lớn qua Redis
    arq_job_id: Optional[str] = None
    if not req.mediaBase64:
        arq_job_id = await _try_enqueue_active_arq_worker(
            "process_live_recording",
            req.sessionId,
            req.recordingUrl.strip(),
            "",
            req.mediaExt,
            req.transcriptHint or "",
        )

    if arq_job_id:
        state = _record_job_state(
            arq_job_id,
            {
                "jobType": "LECTURE_VIDEO_ASR_RAG",
                "sessionId": req.sessionId,
                "dispatchMode": "ARQ_REDIS_WORKER",
                "status": "QUEUED",
            },
        )
        return state

    local_job_id = f"vid-{req.sessionId}-{uuid.uuid4().hex[:8]}"
    state = _record_job_state(
        local_job_id,
        {
            "jobType": "LECTURE_VIDEO_ASR_RAG",
            "sessionId": req.sessionId,
            "dispatchMode": "LOCAL_BOUNDED_SEMAPHORE",
            "status": "QUEUED",
        },
    )
    _schedule_bounded_local_job(
        local_job_id,
        lambda: process_live_recording(
            {},
            req.sessionId,
            req.recordingUrl.strip(),
            req.mediaBase64 or "",
            req.mediaExt,
            req.transcriptHint or "",
        ),
    )
    return state


@media_router.post("/ingest-material-async", status_code=202)
async def ingest_lecture_material_async(req: AsyncMaterialIngestRequest):
    """Tiếp nhận bất đồng bộ (`202 Accepted`) tác vụ bóc tách Slide PDF / Markdown và nạp vào `knowledge_chunks`."""
    arq_job_id: Optional[str] = None
    if not req.pdfBase64:
        arq_job_id = await _try_enqueue_active_arq_worker(
            "ingest_session_material",
            req.sessionId,
            req.r2Key.strip(),
            req.rawMarkdown,
            "",
            req.attachmentId,
        )

    if arq_job_id:
        return _record_job_state(
            arq_job_id,
            {
                "jobType": "LECTURE_MATERIAL_RAG",
                "sessionId": req.sessionId,
                "dispatchMode": "ARQ_REDIS_WORKER",
                "status": "QUEUED",
            },
        )

    local_job_id = f"mat-{req.sessionId}-{uuid.uuid4().hex[:8]}"
    state = _record_job_state(
        local_job_id,
        {
            "jobType": "LECTURE_MATERIAL_RAG",
            "sessionId": req.sessionId,
            "dispatchMode": "LOCAL_BOUNDED_SEMAPHORE",
            "status": "QUEUED",
        },
    )
    _schedule_bounded_local_job(
        local_job_id,
        lambda: ingest_session_material(
            {},
            req.sessionId,
            req.r2Key.strip(),
            req.rawMarkdown,
            req.pdfBase64 or "",
            req.attachmentId,
        ),
        sem=_doc_media_semaphore,
    )
    return state


@media_router.get("/jobs/{job_id}")
async def get_media_ingest_job_status(job_id: str):
    """Tra cứu trạng thái xử lý ngầm của tác vụ bóc tách video/học liệu."""
    job = _media_jobs_registry.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Không tìm thấy mã tác vụ xử lý media")
    return job
