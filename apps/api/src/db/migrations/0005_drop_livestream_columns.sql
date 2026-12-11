-- 0005_drop_livestream_columns.sql
-- Gỡ bỏ tính năng Phòng học Trực tuyến Livestream (LiveKit SFU): các cột chỉ phục vụ riêng tính năng này.
-- Cột `class_sessions.status` vẫn giữ giá trị enum 'LIVE' cho tương thích dữ liệu cũ, nhưng không còn route nào gán giá trị này nữa.
ALTER TABLE class_sessions
  DROP COLUMN IF EXISTS livekit_room_name;

ALTER TABLE session_progress
  DROP COLUMN IF EXISTS attended_live;
