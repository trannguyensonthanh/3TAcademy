"""Tác vụ nền bất đồng bộ (ARQ Worker + Bounded Local GPU Queue) nạp học liệu & phiên âm video bài giảng.

Cải tiến Phần 3 (Production Lecture Intelligence):
1. Hỗ trợ đa nguồn đầu vào cho bài giảng: đường dẫn cục bộ, URL `http(s)://` từ Cloudflare R2 / CDN, hoặc luồng Base64 trực tiếp; giải mã mọi định dạng `.mp4`/`.webm` sang `16kHz Mono WAV` qua `PyAV`.
2. Bóc tách PDF Slide bài giảng theo khối tọa độ 2D (`extract_pdf_2d_layout_text`) khi giảng viên đính kèm tệp `.pdf`.
3. Lập chỉ mục Video 2 Tầng Mịn (`Fine-Grained Sliding Windows 48s` + `Cosine-Shift Auto-Chapters`):
   - Lưu nguyên văn lời giảng theo từng cửa sổ trượt `~48s` (gối đầu `10s`) kèm `start_sec`, `end_sec` vào `knowledge_chunks (source_type = 'VIDEO_TRANSCRIPT')` để AI Tutor trả lời sâu từng chi tiết và nhảy đúng giây video.
   - Đồng thời cập nhật tóm tắt trích chọn MMR + mục lục chương tự động vào `class_sessions.ai_summary_md`.
"""

import base64
import hashlib
import re
from typing import Any, Dict, List, Optional
import structlog
from arq.connections import RedisSettings

from ..career.interview_engine import extract_pdf_2d_layout_text
from ..core.config import settings
from ..core.db import get_db_pool
from ..core.llm_gateway import get_http_client
from ..live_copilot.asr_whisper import (
    build_fine_grained_transcript_windows,
    extract_dynamic_technical_glossary,
    transcribe_media_pipeline,
)
from ..live_copilot.topic_segmenter import (
    segment_topics_cosine_shift,
    summarize_extractive_mmr,
)
from ..rag.chunker import chunk_text
from ..rag.embedder import embed_texts_neural_1024, format_pgvector_literal

logger = structlog.get_logger()


def _extract_pdf_pages_with_numbers(pdf_bytes: bytes, max_pages: int = 60) -> List[Dict[str, Any]]:
    """Trích xuất văn bản từng trang PDF kèm số trang vật lý thật (`1..N`) để lưu chính xác `page_number` vào RAG."""
    pages_out: List[Dict[str, Any]] = []
    try:
        try:
            import pymupdf as pdf_engine  # type: ignore[import-not-found]
        except ImportError:
            import fitz as pdf_engine  # type: ignore[import-not-found]

        doc = pdf_engine.open(stream=pdf_bytes, filetype="pdf")
        limit = min(len(doc), max_pages)
        for p_idx in range(limit):
            single_bytes = doc.convert_to_pdf(from_page=p_idx, to_page=p_idx)
            layout = extract_pdf_2d_layout_text(single_bytes, max_pages=1)
            p_text = str(layout.get("text") or "").strip()
            if p_text:
                pages_out.append({"pageNumber": p_idx + 1, "text": p_text})
        doc.close()
    except Exception:
        layout = extract_pdf_2d_layout_text(pdf_bytes, max_pages=max_pages)
        fallback_txt = str(layout.get("text") or "").strip()
        if fallback_txt:
            pages_out.append({"pageNumber": None, "text": fallback_txt})
    return pages_out


async def _fetch_remote_document_pages(url: str) -> List[Dict[str, Any]]:
    """Tải nội dung tài liệu `.md` / `.txt` / `.pdf` từ URL R2/CDN và trích xuất văn bản kèm số trang thật."""
    from urllib.parse import urlparse

    parsed = urlparse(url.strip())
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        return []
    if parsed.hostname.lower().startswith("169.254."):
        return []

    try:
        client = get_http_client()
        resp = await client.get(url, follow_redirects=True, timeout=30.0)
        resp.raise_for_status()
        content_bytes = resp.content
        if len(content_bytes) > 35 * 1024 * 1024:
            return []
        is_pdf = (
            parsed.path.lower().endswith(".pdf")
            or "pdf" in (resp.headers.get("content-type") or "").lower()
            or content_bytes[:5] == b"%PDF-"
        )
        if is_pdf:
            return _extract_pdf_pages_with_numbers(content_bytes, max_pages=60)
        decoded = content_bytes.decode("utf-8", errors="ignore").strip()
        return [{"pageNumber": None, "text": decoded}] if decoded else []
    except Exception as exc:
        logger.warning("Remote material fetch skipped", url=url[:120], error=str(exc))
        return []


async def ingest_session_material(
    ctx: Any,
    session_id: int,
    r2_key: str,
    raw_markdown: str = "",
    pdf_base64: str = "",
    attachment_id: Optional[int] = None,
) -> Dict[str, Any]:
    """Tác vụ nền nạp tài liệu/slide buổi học (`.md`, `.txt`, `.pdf`) vào kho vector RAG (`knowledge_chunks`) kèm `attachment_id`."""
    logger.info("Ingesting session material", session_id=session_id, r2_key=r2_key)
    page_entries: List[Dict[str, Any]] = []
    effective_md = (raw_markdown or "").strip()
    if effective_md:
        page_entries.append({"pageNumber": None, "text": effective_md})

    if not page_entries and pdf_base64 and pdf_base64.strip():
        try:
            clean_b64 = re.sub(r"^data:[^;]+;base64,", "", pdf_base64.strip())
            pdf_bytes = base64.b64decode(clean_b64)
            page_entries = _extract_pdf_pages_with_numbers(pdf_bytes, max_pages=60)
        except Exception as exc:
            logger.warning("Failed decoding material pdf_base64", error=str(exc))

    if not page_entries and r2_key and r2_key.strip().lower().startswith(("http://", "https://")):
        page_entries = await _fetch_remote_document_pages(r2_key.strip())

    if not page_entries:
        return {"status": "SKIPPED_EMPTY", "session_id": session_id}

    chunks: List[Dict[str, Any]] = []
    for pe in page_entries:
        p_num = pe.get("pageNumber")
        for sub_ch in chunk_text(str(pe.get("text") or "")):
            chunks.append({"content": sub_ch["content"], "pageNumber": p_num})

    if not chunks:
        return {"status": "SKIPPED_EMPTY", "session_id": session_id}

    pool = await get_db_pool()
    inserted = 0
    async with pool.acquire() as conn:
        sess = await conn.fetchrow(
            """
            SELECT s.id, s.cohort_id, ch.course_id
            FROM class_sessions s
            INNER JOIN cohorts ch ON ch.id = s.cohort_id
            WHERE s.id = $1
            """,
            session_id,
        )
        if not sess:
            return {"status": "SESSION_NOT_FOUND", "session_id": session_id}

        resolved_attachment_id: Optional[int] = int(attachment_id) if attachment_id else None
        if resolved_attachment_id is None and r2_key and r2_key.strip():
            att_row = await conn.fetchrow(
                """
                SELECT id
                FROM session_attachments
                WHERE session_id = $1 AND r2_object_key = $2
                ORDER BY id DESC
                LIMIT 1
                """,
                session_id,
                r2_key.strip(),
            )
            if att_row:
                resolved_attachment_id = int(att_row["id"])

        chunk_vectors = embed_texts_neural_1024([ch["content"] for ch in chunks], is_query=False)
        for idx, (ch, vec_1024) in enumerate(zip(chunks, chunk_vectors), start=1):
            content = ch["content"]
            real_page_num = ch.get("pageNumber")
            ch_hash = hashlib.sha256(f"{session_id}:doc:{r2_key}:{idx}:{content}".encode("utf-8")).hexdigest()
            vec_lit = format_pgvector_literal(vec_1024)
            await conn.execute(
                """
                INSERT INTO knowledge_chunks (
                    visibility, course_id, cohort_id, session_id, attachment_id, source_type,
                    chunk_index, content, content_hash, page_number, embedding
                )
                SELECT 'ENROLLED_ONLY', $1, $2, $3, $4, 'ATTACHMENT_DOC', $5, $6, $7::varchar(64), $8, $9::vector
                WHERE NOT EXISTS (
                    SELECT 1 FROM knowledge_chunks WHERE content_hash = $7::varchar(64)
                )
                """,
                int(sess["course_id"]),
                int(sess["cohort_id"]),
                session_id,
                resolved_attachment_id,
                idx,
                content,
                ch_hash,
                real_page_num,
                vec_lit,
            )
            inserted += 1

    return {"status": "INDEXED", "session_id": session_id, "chunks_indexed": inserted}


def _format_lecture_summary_with_chapters(
    mmr_summary_md: str,
    chapters: List[Dict[str, Any]],
) -> str:
    """Kết hợp bản tóm tắt MMR với mục lục mốc thời gian chương tự động cho trang phòng học Video."""
    parts: List[str] = []
    if mmr_summary_md.strip():
        parts.append(mmr_summary_md.strip())
    if chapters:
        ch_lines = ["### Mục lục bài giảng tự động (AI Chapters)"]
        for ch in chapters[:10]:
            st = int(round(float(ch.get("startSec", 0.0))))
            mm, ss = st // 60, st % 60
            title = str(ch.get("title") or "Nội dung trọng tâm").strip()
            summary = str(ch.get("summary") or "").strip()
            ch_lines.append(f"- **[{mm:02d}:{ss:02d}] {title}:** {summary}")
        parts.append("\n".join(ch_lines))
    return "\n\n".join(parts).strip()


async def process_live_recording(
    ctx: Any,
    session_id: int,
    recording_path: str,
    media_base64: str = "",
    media_ext: str = ".mp4",
    transcript_hint: str = "",
) -> Dict[str, Any]:
    """Tác vụ nền hậu xử lý bản ghi bài giảng: Faster-Whisper GPU -> Cửa sổ trượt 48s + Auto-Chapters -> MMR -> pgvector."""
    logger.info(
        "Processing lecture recording with Dynamic Glossary + Faster-Whisper + Fine-Grained Windows",
        session_id=session_id,
        recording_path=(recording_path or "")[:120],
    )
    pool = await get_db_pool()
    sess = None
    dynamic_glossary: Optional[str] = None

    async with pool.acquire() as conn:
        sess = await conn.fetchrow(
            """
            SELECT s.id, s.title AS session_title, s.description_md, s.cohort_id,
                   ch.course_id, c.title AS course_title
            FROM class_sessions s
            INNER JOIN cohorts ch ON ch.id = s.cohort_id
            INNER JOIN courses c ON c.id = ch.course_id
            WHERE s.id = $1
            """,
            session_id,
        )
        if sess:
            doc_rows = await conn.fetch(
                """
                SELECT content
                FROM knowledge_chunks
                WHERE (session_id = $1 OR course_id = $2)
                  AND source_type IN ('ATTACHMENT_DOC', 'PUBLIC_CATALOG')
                ORDER BY (CASE WHEN session_id = $1 THEN 0 ELSE 1 END), id ASC
                LIMIT 12
                """,
                session_id,
                int(sess["course_id"]),
            )
            title_ctx = f"{sess['course_title']} - {sess['session_title']}"
            seed_docs = [str(r["content"]) for r in doc_rows]
            if sess.get("description_md"):
                seed_docs.insert(0, str(sess["description_md"]))
            dynamic_glossary = extract_dynamic_technical_glossary(
                seed_docs,
                title_context=title_ctx,
            )

    if not sess:
        return {"status": "SESSION_NOT_FOUND", "session_id": session_id}

    asr_res = await transcribe_media_pipeline(
        media_path=recording_path,
        transcript_hint=transcript_hint or None,
        language="vi",
        domain_glossary=dynamic_glossary,
        media_base64=media_base64 or None,
        media_ext=media_ext,
    )
    segments = asr_res.get("segments") or []
    if not segments:
        return {
            "status": "SKIPPED_NO_SPEECH",
            "session_id": session_id,
            "asr_engine": asr_res.get("engine", "NONE"),
        }

    chapters = segment_topics_cosine_shift(segments)
    mmr = summarize_extractive_mmr(segments, max_sentences=5)
    fine_windows = build_fine_grained_transcript_windows(segments, window_sec=30.0, overlap_sec=7.0)
    rich_summary_md = _format_lecture_summary_with_chapters(mmr.get("summaryMd", ""), chapters)
    measured_dur = int(round(float((asr_res.get("vad") or {}).get("durationSec") or 0.0)))
    vtt_text = str(asr_res.get("vtt") or "").strip()

    # Tách rõ nhãn nguồn: cửa sổ lời giảng nguyên văn ~30s (`VIDEO_TRANSCRIPT`) và mục lục chương (`VIDEO_CHAPTER`)
    records_to_embed: List[Dict[str, Any]] = []
    for win in fine_windows:
        records_to_embed.append(
            {
                "sourceType": "VIDEO_TRANSCRIPT",
                "startSec": int(round(float(win["startSec"]))),
                "endSec": int(round(float(win["endSec"]))),
                "content": f"{sess['session_title']} — {win['content']}",
            }
        )
    for ch in chapters:
        records_to_embed.append(
            {
                "sourceType": "VIDEO_CHAPTER",
                "startSec": int(round(float(ch["startSec"]))),
                "endSec": int(round(float(ch["endSec"]))),
                "content": f"[Chương bài giảng] {ch['title']}: {ch['summary']}",
            }
        )

    vectors_1024 = embed_texts_neural_1024([r["content"] for r in records_to_embed], is_query=False)

    async with pool.acquire() as conn:
        async with conn.transaction():
            if rich_summary_md:
                if measured_dur >= 15:
                    await conn.execute(
                        """
                        UPDATE class_sessions
                        SET ai_summary_md = $1, duration_seconds = $2, updated_at = NOW()
                        WHERE id = $3
                        """,
                        rich_summary_md,
                        measured_dur,
                        session_id,
                    )
                else:
                    await conn.execute(
                        "UPDATE class_sessions SET ai_summary_md = $1, updated_at = NOW() WHERE id = $2",
                        rich_summary_md,
                        session_id,
                    )

            if vtt_text:
                vtt_key = f"inline://sessions/{session_id}/vi.vtt"
                has_vtt_col = await conn.fetchval(
                    """
                    SELECT EXISTS (
                        SELECT 1
                        FROM information_schema.columns
                        WHERE table_name = 'session_subtitles' AND column_name = 'vtt_content'
                    )
                    """
                )
                if has_vtt_col:
                    await conn.execute(
                        """
                        INSERT INTO session_subtitles (session_id, language_code, vtt_r2_key, vtt_content, is_auto_generated)
                        VALUES ($1, 'vi', $2, $3, TRUE)
                        ON CONFLICT (session_id, language_code)
                        DO UPDATE SET vtt_content = EXCLUDED.vtt_content, is_auto_generated = TRUE
                        """,
                        session_id,
                        vtt_key,
                        vtt_text,
                    )

            if records_to_embed:
                await conn.execute(
                    """
                    DELETE FROM knowledge_chunks
                    WHERE session_id = $1 AND source_type IN ('VIDEO_TRANSCRIPT', 'VIDEO_CHAPTER')
                    """,
                    session_id,
                )

                for idx, (rec, vec_1024) in enumerate(zip(records_to_embed, vectors_1024), start=1):
                    src_type = str(rec.get("sourceType") or "VIDEO_TRANSCRIPT")
                    ch_hash = hashlib.sha256(
                        f"{session_id}:vid:{src_type}:{idx}:{rec['startSec']}:{rec['content']}".encode("utf-8")
                    ).hexdigest()
                    vec_lit = format_pgvector_literal(vec_1024)
                    await conn.execute(
                        """
                        INSERT INTO knowledge_chunks (
                            visibility, course_id, cohort_id, session_id, source_type,
                            chunk_index, content, content_hash, start_sec, end_sec, embedding
                        )
                        SELECT 'ENROLLED_ONLY', $1, $2, $3, $4, $5, $6, $7::varchar(64), $8, $9, $10::vector
                        WHERE NOT EXISTS (
                            SELECT 1 FROM knowledge_chunks WHERE content_hash = $7::varchar(64)
                        )
                        """,
                        int(sess["course_id"]),
                        int(sess["cohort_id"]),
                        session_id,
                        src_type,
                        idx,
                        rec["content"],
                        ch_hash,
                        rec["startSec"],
                        rec["endSec"],
                        vec_lit,
                    )

    return {
        "status": "PROCESSED",
        "session_id": session_id,
        "asr_engine": asr_res["engine"],
        "segments_count": len(segments),
        "fine_windows_indexed": len(fine_windows),
        "chapters_count": len(chapters),
        "total_chunks_indexed": len(records_to_embed),
    }


class WorkerSettings:
    """Cấu hình tiến trình ARQ Worker: đăng ký danh sách tác vụ, kết nối Redis và giới hạn tối đa 2 job GPU song song."""

    functions = [ingest_session_material, process_live_recording]
    redis_settings = RedisSettings.from_dsn(settings.REDIS_URL)
    max_jobs = 2
