-- 0004_video_chapters_and_subtitles.sql
-- 1. Bổ sung cột lưu nội dung phụ đề chuẩn WebVTT trực tiếp trong bảng session_subtitles
ALTER TABLE session_subtitles
  ADD COLUMN IF NOT EXISTS vtt_content TEXT;

-- 2. Tách nhãn nguồn cho các bản ghi mục lục chương đã nạp trước đó (không cần chạy lại Whisper)
UPDATE knowledge_chunks
SET source_type = 'VIDEO_CHAPTER'
WHERE source_type = 'VIDEO_TRANSCRIPT'
  AND LTRIM(content) LIKE '[Chương bài giảng]%';

-- 3. Gắn bù attachment_id cho các bản ghi tài liệu cũ khi buổi học có đúng 1 tệp đính kèm
UPDATE knowledge_chunks kc
SET attachment_id = sub.only_att_id
FROM (
  SELECT session_id, MIN(id) AS only_att_id
  FROM session_attachments
  GROUP BY session_id
  HAVING COUNT(*) = 1
) sub
WHERE kc.session_id = sub.session_id
  AND kc.source_type = 'ATTACHMENT_DOC'
  AND kc.attachment_id IS NULL;
