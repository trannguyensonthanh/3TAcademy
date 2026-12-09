-- ============================================================================
-- Migration 0003: Bảng thu thập Lịch sử Tương tác Người học (Learner Interactions)
-- Phục vụ trích xuất Đặc trưng Hành vi & Hệ thống Khuyến nghị Khóa học Cá nhân hóa
-- ============================================================================

CREATE TABLE IF NOT EXISTS learner_interactions (
  id BIGSERIAL PRIMARY KEY,
  account_id BIGINT REFERENCES accounts(id) ON DELETE CASCADE,
  interaction_type VARCHAR(40) NOT NULL,
  course_id BIGINT REFERENCES courses(id) ON DELETE SET NULL,
  cohort_id BIGINT REFERENCES cohorts(id) ON DELETE SET NULL,
  session_id BIGINT REFERENCES class_sessions(id) ON DELETE SET NULL,
  query_text TEXT,
  weight REAL NOT NULL DEFAULT 1.0,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_learner_interactions_account_time
  ON learner_interactions (account_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_learner_interactions_course_type
  ON learner_interactions (course_id, interaction_type);
