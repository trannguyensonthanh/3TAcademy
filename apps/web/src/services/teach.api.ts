/**
 * ============================================================================
 * FILE: teach.api.ts
 * KIẾN TRÚC 3 TẦNG: Frontend (`apps/web`) — Service Cổng Giảng dạy (Instructor Portal)
 * ============================================================================
 * Vai trò:
 *   - Cung cấp toàn bộ API đặc quyền cho vai trò Giảng viên (`INSTRUCTOR`) và Quản trị viên (`ADMIN`):
 *     1. Quản lý lịch dạy, danh sách đợt học phụ trách, chi tiết lớp & chi tiết từng buổi học.
 *     2. Biên tập tài liệu, tóm tắt bài giảng AI, tải lên & công bố video bài giảng (`SCHEDULED` / `REPLAY_READY`).
 *     3. Soạn & công bố đề kiểm tra — bao gồm tính năng gọi AI tự động sinh đề trắc nghiệm nháp từ transcript.
 *     4. Xác thực hỏi đáp Q&A, hậu kiểm ca thi bị AI Proctoring gắn cờ và gửi lời nhắc học cá nhân hóa bằng AI.
 *
 * Liên kết chéo (Cross-layer):
 *   - Được gọi bởi: `InstructorPortalView.tsx`, `AcademyContext.tsx`.
 *   - Gọi sang Backend: `apps/api/src/modules/teach/teach.routes.ts`
 *     (được bảo vệ bởi `requireAuth` + `requireRole(['INSTRUCTOR', 'ADMIN'])`;
 *     phối hợp `r2.service.ts`, `skillMasteryModel.ts`).
 *   - Kết nối tầng AI Service: Endpoint `POST /teach/sessions/:sessionId/generate-quiz` gọi qua
 *     `aiServiceClient.generateQuizDraft` tới `POST /api/v1/ai/assessments/generate-quiz`
 *     (định nghĩa tại `apps/ai-service/src/api/routes/grading_ai.py`, route `/generate-quiz`).
 * ============================================================================
 */

import { httpRequest } from './apiClient';
import {
  Cohort,
  ClassSession,
  DiscussionThread,
  CohortMaterial,
  Enrollment,
  ChatMessage,
  Notification,
  McqQuestionItem,
  AssessmentPublishStatus,
} from '../types/domain';

export type { McqQuestionItem, AssessmentPublishStatus };

/** Tùy chọn kỹ năng thuộc khóa học để giảng viên gắn thẻ cho từng câu hỏi trắc nghiệm phục vụ mô hình IRT. */
export interface CourseSkillOption {
  id: string;
  code: string;
  name: string;
  role?: string;
}

export interface ExamCameraEvidenceEvent {
  id: string;
  eventType: string;
  category?: 'CAMERA_CV' | 'AUDIO_VAD' | 'BROWSER_GUARD';
  timestamp: string;
  occurrenceCount?: number;
  confidence?: number;
  riskDelta: number;
  snapshotUrl: string;
  note: string;
}

/** Bản ghi ca thi cuối khóa bị hệ thống AI Proctoring gắn cờ bất thường, chờ Giảng viên xem xét hậu kiểm. */
export interface ExamCameraReviewItem {
  id: string;
  studentName: string;
  studentEmail?: string;
  studentFaceReferenceUrl?: string;
  cohortCode: string;
  examTitle?: string;
  mcqScore: string;
  submittedAt?: string;
  totalRiskScore?: number;
  hasAlerts?: boolean;
  autoClean?: boolean;
  integrityStatus?: string;
  cameraFlagReason: string;
  aiDetectedReason?: string;
  instructorReviewNote?: string;
  cameraTimestamp: string;
  snapshotNote: string;
  evidencePhotoUrl?: string;
  evidenceEvents?: ExamCameraEvidenceEvent[];
  decision: 'PENDING' | 'APPROVED' | 'RETAKE_REQUIRED';
}

export type QuizDifficultyLevel = 'MIXED' | 'EASY' | 'MEDIUM' | 'HARD';

export interface GenerateSessionQuizOptions {
  questionCount?: number;
  difficulty?: QuizDifficultyLevel;
  instructorPrompt?: string;
  mode?: 'REPLACE' | 'APPEND';
}

export const teachApi = {
  /**
   * **Mục tiêu:** Tải toàn bộ bảng điều phối giảng dạy của giảng viên: buổi đang Live, lịch dạy sắp tới, hàng chờ hậu kiểm Proctoring, danh sách ghi danh học viên (kèm điểm rủi ro bỏ học), thảo luận và tài liệu.
   * **Liên kết luồng (Cross-layer):**
   *   - Gọi từ: `InstructorPortalView.tsx`, `AcademyContext.tsx`.
   *   - Gọi tới: `GET /api/v1/teach/schedule` (`apps/api/src/modules/teach/teach.routes.ts`).
   * **Đầu vào / Đầu ra (Input / Output):** Output: Gói dữ liệu tổng hợp lịch dạy và danh sách cần xử lý của giảng viên.
   */
  getInstructorSchedule: () =>
    httpRequest<{
      upcomingSessions: ClassSession[];
      allSessions: ClassSession[];
      examReviews: ExamCameraReviewItem[];
      enrollments: Enrollment[];
      chatMessages: ChatMessage[];
      notifications: Notification[];
      discussions: DiscussionThread[];
      materials: CohortMaterial[];
    }>('/teach/schedule', {
      method: 'GET',
    }),

  /**
   * **Mục tiêu:** Lấy danh sách các đợt học (cohorts) thuộc quyền phụ trách của giảng viên hiện tại (hoặc toàn bộ nếu là ADMIN).
   * **Liên kết luồng (Cross-layer):**
   *   - Gọi từ: `InstructorPortalView.tsx`.
   *   - Gọi tới: `GET /api/v1/teach/cohorts` (`apps/api/src/modules/teach/teach.routes.ts`).
   * **Đầu vào / Đầu ra (Input / Output):** Output: `Promise<Cohort[]>`.
   */
  getInstructorCohorts: () =>
    httpRequest<Cohort[]>('/teach/cohorts', {
      method: 'GET',
    }),

  /**
   * **Mục tiêu:** Xem chi tiết một đợt học dưới góc nhìn giảng viên: toàn bộ buổi học, đề Kỳ thi cuối khóa (bao gồm đáp án đúng), danh mục kỹ năng khóa học, danh sách học viên, thảo luận và tài liệu.
   * **Liên kết luồng (Cross-layer):**
   *   - Gọi từ: `InstructorPortalView.tsx`.
   *   - Gọi tới: `GET /api/v1/teach/cohorts/:cohortId` (`apps/api/src/modules/teach/teach.routes.ts`).
   * **Đầu vào / Đầu ra (Input / Output):** Input: `cohortId`; Output: Chi tiết đợt học, bộ câu hỏi Final Exam và tài nguyên liên quan.
   */
  getInstructorCohortDetail: (cohortId: string) =>
    httpRequest<{
      cohort: Cohort;
      sessions: ClassSession[];
      finalExamAssessmentId?: string;
      finalExamQuestions: McqQuestionItem[];
      finalExamPublishStatus?: AssessmentPublishStatus;
      courseSkills?: CourseSkillOption[];
      enrollments?: Enrollment[];
      discussions?: DiscussionThread[];
      materials?: CohortMaterial[];
    }>(`/teach/cohorts/${encodeURIComponent(cohortId)}`, {
      method: 'GET',
    }),

  /**
   * **Mục tiêu:** Lấy chi tiết một buổi học cho giảng viên biên soạn: video phát lại, bộ câu hỏi Quiz cuối buổi kèm đáp án/giải thích, trạng thái xuất bản, tài liệu và thảo luận.
   * **Liên kết luồng (Cross-layer):**
   *   - Gọi từ: `InstructorPortalView.tsx`.
   *   - Gọi tới: `GET /api/v1/teach/cohorts/:cohortId/sessions/:sessionId` (`apps/api/src/modules/teach/teach.routes.ts`).
   * **Đầu vào / Đầu ra (Input / Output):** Input: `cohortId`, `sessionId`; Output: Thông tin buổi học và ngân hàng câu hỏi của buổi.
   */
  getInstructorSessionDetail: (cohortId: string, sessionId: string) =>
    httpRequest<{
      session: ClassSession;
      videoUrl?: string;
      playbackType?: 'MP4' | 'HLS' | 'NONE';
      assessmentId?: string;
      questions: McqQuestionItem[];
      publishStatus: AssessmentPublishStatus;
      courseSkills?: CourseSkillOption[];
      materials?: CohortMaterial[];
      discussions?: DiscussionThread[];
    }>(
      `/teach/cohorts/${encodeURIComponent(cohortId)}/sessions/${encodeURIComponent(
        sessionId
      )}`,
      { method: 'GET' }
    ),

  /**
   * **Mục tiêu:** Cập nhật nhanh nội dung tóm tắt Markdown (`aiSummaryMd`) của một buổi học (đồng thời Backend re-index embedding vào `knowledge_chunks` cho Trợ giảng AI RAG).
   * **Liên kết luồng (Cross-layer):**
   *   - Gọi từ: `AcademyContext.tsx`.
   *   - Gọi tới: `PUT /api/v1/teach/sessions/:sessionId/materials` (`apps/api/src/modules/teach/teach.routes.ts`).
   * **Đầu vào / Đầu ra (Input / Output):** Input: `sessionId`, `aiSummaryMd`; Output: Trạng thái cập nhật và bản ghi buổi học mới nhất.
   */
  updateSessionSummary: (sessionId: string, aiSummaryMd: string) =>
    httpRequest<{
      sessionId: string;
      updated: boolean;
      updatedAt: string;
      videoUrl?: string;
      session?: ClassSession;
    }>(`/teach/sessions/${encodeURIComponent(sessionId)}/materials`, {
      method: 'PUT',
      body: JSON.stringify({ aiSummaryMd }),
    }),

  /**
   * **Mục tiêu:** Cập nhật toàn diện siêu dữ liệu buổi học (tiêu đề, tóm tắt, giờ học, nguồn video R2, trạng thái) và/hoặc đính kèm thêm tài liệu mới (Slide, PDF, GitHub Repo, Notebook).
   * **Liên kết luồng (Cross-layer):**
   *   - Gọi từ: `InstructorPortalView.tsx`, `AcademyContext.tsx`.
   *   - Gọi tới: `PUT /api/v1/teach/sessions/:sessionId/materials` (`apps/api/src/modules/teach/teach.routes.ts` — cập nhật `class_sessions`, `session_attachments` và `knowledge_chunks`).
   * **Đầu vào / Đầu ra (Input / Output):** Input: `sessionId`, `payload` các trường cần sửa/thêm; Output: Bản ghi buổi học và tài liệu vừa tạo.
   */
  updateSessionMaterials: (
    sessionId: string,
    payload: {
      title?: string;
      aiSummaryMd?: string;
      scheduledStart?: string;
      videoR2Key?: string;
      status?: 'LIVE' | 'SCHEDULED' | 'REPLAY_READY';
      durationSeconds?: number;
      cohortId?: string;
      sessionOrder?: number;
      materialTitle?: string;
      materialUrl?: string;
      fileType?: 'VIDEO' | 'SLIDE' | 'PDF' | 'REPO' | 'NOTEBOOK';
    }
  ) =>
    httpRequest<{
      sessionId: string;
      updated: boolean;
      updatedAt: string;
      videoUrl?: string;
      playbackType?: 'MP4' | 'HLS' | 'NONE';
      session?: ClassSession;
      material?: CohortMaterial;
    }>(`/teach/sessions/${encodeURIComponent(sessionId)}/materials`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  /**
   * **Mục tiêu:** Tải trực tiếp tệp `.pdf` từ máy tính giảng viên lên Cloudflare R2, lưu vào `session_attachments` và tự động bóc tách nạp kho tri thức Neural RAG.
   */
  uploadSessionPdfMaterial: (
    sessionId: string,
    file: File,
    customTitle?: string
  ) => {
    const titleQuery =
      customTitle && customTitle.trim()
        ? `&title=${encodeURIComponent(customTitle.trim())}`
        : '';
    return httpRequest<{
      sessionId: string;
      uploaded: boolean;
      downloadUrl: string;
      r2Key: string;
      ragIngestionQueued: boolean;
      material: CohortMaterial;
    }>(
      `/teach/sessions/${encodeURIComponent(sessionId)}/materials/upload-pdf?fileName=${encodeURIComponent(
        file.name
      )}${titleQuery}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': file.type || 'application/pdf',
        },
        body: file,
      }
    );
  },

  /**
   * **Mục tiêu:** Tải tệp video bài giảng thay thế (.mp4 / .webm luồng nhị phân lên tới 500MB, hoặc URL) ở chế độ NHÁP (`SCHEDULED`) để giảng viên kiểm tra trước khi công bố cho học viên.
   */
  uploadSessionDraftVideo: (
    sessionId: string,
    input: { file?: File; videoUrl?: string; durationSeconds?: number }
  ) => {
    const durParam =
      input.durationSeconds && input.durationSeconds > 0
        ? `&durationSeconds=${Math.round(input.durationSeconds)}`
        : '';
    if (input.file) {
      return httpRequest<{
        sessionId: string;
        status: 'SCHEDULED';
        isDraft: boolean;
        videoR2Key: string;
        videoUrl: string;
        playbackType: 'MP4' | 'HLS' | 'NONE';
        durationSeconds?: number | null;
        sizeBytes: number;
      }>(
        `/teach/sessions/${encodeURIComponent(sessionId)}/video-draft/upload?fileName=${encodeURIComponent(
          input.file.name
        )}${durParam}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': input.file.type || 'application/octet-stream',
          },
          body: input.file,
        }
      );
    }
    return httpRequest<{
      sessionId: string;
      status: 'SCHEDULED';
      isDraft: boolean;
      videoR2Key: string;
      videoUrl: string;
      playbackType: 'MP4' | 'HLS' | 'NONE';
      durationSeconds?: number | null;
      sizeBytes: number;
    }>(`/teach/sessions/${encodeURIComponent(sessionId)}/video-draft/upload`, {
      method: 'POST',
      body: JSON.stringify({
        videoUrl: input.videoUrl,
        durationSeconds: input.durationSeconds,
      }),
    });
  },

  /**
   * **Mục tiêu:** Gỡ bản nháp video chưa công bố để giảng viên chọn lại tệp khác (bị chặn cứng nếu đã công bố chính thức).
   */
  deleteSessionDraftVideo: (sessionId: string) =>
    httpRequest<{
      sessionId: string;
      status: 'SCHEDULED';
      videoR2Key: string;
      videoUrl: string;
      deletedDraft: boolean;
    }>(`/teach/sessions/${encodeURIComponent(sessionId)}/video-draft`, {
      method: 'DELETE',
    }),

  /**
   * **Mục tiêu:** Công bố chính thức video nháp thành bản ghi buổi học (`REPLAY_READY`), khóa cố định vĩnh viễn và kích hoạt Faster-Whisper + RAG.
   */
  publishSessionDraftVideo: (sessionId: string, durationSeconds?: number) =>
    httpRequest<{
      sessionId: string;
      status: 'REPLAY_READY';
      locked: boolean;
      videoR2Key: string;
      videoUrl: string;
      playbackType: 'MP4' | 'HLS' | 'NONE';
      aiIngestionQueued: boolean;
    }>(`/teach/sessions/${encodeURIComponent(sessionId)}/video-draft/publish`, {
      method: 'POST',
      body: JSON.stringify(durationSeconds ? { durationSeconds } : {}),
    }),

  /**
   * **Mục tiêu:** Kích hoạt AI tự động biên soạn bộ câu hỏi trắc nghiệm nháp (`DRAFT`) dựa trên transcript, tóm tắt và danh sách kỹ năng của buổi học.
   * **Liên kết luồng (Cross-layer):**
   *   - Gọi từ: `InstructorPortalView.tsx`, `AcademyContext.tsx`.
   *   - Gọi tới: `POST /api/v1/teach/sessions/:sessionId/generate-quiz` (`apps/api/src/modules/teach/teach.routes.ts`)
   *     -> Backend gọi `aiServiceClient.generateQuizDraft` -> `POST /api/v1/ai/assessments/generate-quiz` tại
   *     `apps/ai-service/src/api/routes/grading_ai.py` (tạo câu hỏi có 4 phương án, đáp án đúng, giải thích Markdown và gắn `skillId`), sau đó lưu vào bảng `assessments` & `assessment_items`.
   * **Đầu vào / Đầu ra (Input / Output):** Input: `sessionId`; Output: `{ assessmentId, sessionId, status, items }`.
   */
  generateSessionQuizByAi: (sessionId: string, options?: GenerateSessionQuizOptions) =>
    httpRequest<{
      assessmentId: string;
      sessionId: string;
      status: AssessmentPublishStatus;
      generatedCount?: number;
      items: McqQuestionItem[];
    }>(`/teach/sessions/${encodeURIComponent(sessionId)}/generate-quiz`, {
      method: 'POST',
      body: JSON.stringify(options ?? {}),
    }),

  /**
   * **Mục tiêu:** Gỡ băng đoạn ghi âm giọng nói của Giảng viên qua Faster-Whisper để điền nhanh vào ô định hướng ra đề trắc nghiệm.
   * **Liên kết luồng (Cross-layer):**
   *   - Gọi từ: `InstructorPortalView.tsx`.
   *   - Gọi tới: `POST /api/v1/teach/voice-prompt/transcribe` (`apps/api/src/modules/teach/teach.routes.ts`).
   */
  transcribeInstructorVoicePrompt: (payload: {
    audioBase64: string;
    mimeType?: string;
    sessionId?: string;
  }) =>
    httpRequest<{
      transcript: string;
      durationSeconds: number;
      asrEngine: string;
    }>('/teach/voice-prompt/transcribe', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  /**
   * **Mục tiêu:** Lưu chỉnh sửa ngân hàng câu hỏi và chuyển trạng thái bài kiểm tra/đề thi cuối khóa (mặc định sang `PUBLISHED`) để mở cho học viên làm bài.
   * **Liên kết luồng (Cross-layer):**
   *   - Gọi từ: `InstructorPortalView.tsx`.
   *   - Gọi tới: `PUT /api/v1/teach/assessments/:assessmentId/publish` (`apps/api/src/modules/teach/teach.routes.ts` — cập nhật `assessments` và `assessment_items`).
   * **Đầu vào / Đầu ra (Input / Output):** Input: `assessmentId`, `items: McqQuestionItem[]`, `status` (mặc định `'PUBLISHED'`); Output: Số câu đã công bố `publishedCount` và `publishedAt`.
   */
  publishAssessment: (
    assessmentId: string,
    items: McqQuestionItem[],
    status: AssessmentPublishStatus = 'PUBLISHED'
  ) =>
    httpRequest<{
      assessmentId: string;
      status: AssessmentPublishStatus;
      publishedCount: number;
      publishedAt: string;
    }>(`/teach/assessments/${encodeURIComponent(assessmentId)}/publish`, {
      method: 'PUT',
      body: JSON.stringify({ status, items }),
    }),

  /**
   * **Mục tiêu:** Đăng phản hồi chuyên môn chính thức của giảng viên vào một chủ đề hỏi đáp và tự động gắn dấu xác thực (`verifiedByStaff: true`).
   * **Liên kết luồng (Cross-layer):**
   *   - Gọi từ: `AcademyContext.tsx`.
   *   - Gọi tới: `POST /api/v1/teach/discussions/:threadId/reply` (`apps/api/src/modules/teach/teach.routes.ts` — bảng `discussion_posts`, `discussion_threads`).
   * **Đầu vào / Đầu ra (Input / Output):** Input: `threadId`, `content`; Output: Trạng thái xác thực và chủ đề cập nhật.
   */
  replyAndVerifyDiscussion: (threadId: string, content: string) =>
    httpRequest<{
      threadId: string;
      verifiedByStaff: boolean;
      repliedAt: string;
      thread?: DiscussionThread;
    }>(`/teach/discussions/${encodeURIComponent(threadId)}/reply`, {
      method: 'POST',
      body: JSON.stringify({ content }),
    }),

  /**
   * **Mục tiêu:** Bật hoặc tắt trạng thái xác thực chuyên môn (Verify/Resolve) cho một luồng hỏi đáp (thường dùng khi giảng viên duyệt câu trả lời gợi ý từ AI Tutor là chính xác).
   * **Liên kết luồng (Cross-layer):**
   *   - Gọi từ: `InstructorPortalView.tsx`.
   *   - Gọi tới: `PATCH /api/v1/teach/discussions/:threadId/verify` (`apps/api/src/modules/teach/teach.routes.ts`).
   * **Đầu vào / Đầu ra (Input / Output):** Input: `threadId`, `verified` (mặc định `true`); Output: `{ threadId, verifiedByStaff, isResolved, updatedAt }`.
   */
  verifyDiscussionThread: (threadId: string, verified = true) =>
    httpRequest<{
      threadId: string;
      verifiedByStaff: boolean;
      isResolved: boolean;
      updatedAt: string;
    }>(`/teach/discussions/${encodeURIComponent(threadId)}/verify`, {
      method: 'PATCH',
      body: JSON.stringify({ verified }),
    }),

  /**
   * **Mục tiêu:** Ra quyết định hậu kiểm đối với ca thi cuối khóa bị hệ thống AI Proctoring gắn cờ (`APPROVED`: phê duyệt kết quả thi & mở quyền cấp chứng chỉ; `RETAKE_REQUIRED`: hủy kết quả và yêu cầu học viên thi lại).
   * **Liên kết luồng (Cross-layer):**
   *   - Gọi từ: `InstructorPortalView.tsx`.
   *   - Gọi tới: `PUT /api/v1/teach/exam-reviews/:reviewId` (`apps/api/src/modules/teach/teach.routes.ts` — cập nhật `assessment_attempts.integrityStatus`, `enrollments`, `certificates` và gửi `notifications`).
   * **Đầu vào / Đầu ra (Input / Output):** Input: `reviewId`, `decision: 'APPROVED' | 'RETAKE_REQUIRED'`; Output: `{ reviewId, decision, updatedAt }`.
   */
  reviewExamProctoring: (
    reviewId: string,
    decision: 'APPROVED' | 'RETAKE_REQUIRED',
    note?: string
  ) =>
    httpRequest<{
      reviewId: string;
      decision: 'APPROVED' | 'RETAKE_REQUIRED';
      updatedAt: string;
    }>(`/teach/exam-reviews/${encodeURIComponent(reviewId)}`, {
      method: 'PUT',
      body: JSON.stringify({ decision, ...(note && note.trim() ? { note: note.trim() } : {}) }),
    }),

  /**
   * **Mục tiêu:** Xem chi tiết bài làm của học viên trong một ca thi cuối khóa (từng câu hỏi, đáp án đã chọn, đáp án đúng) để Giảng viên đối chiếu trước khi công nhận kết quả.
   * **Liên kết luồng (Cross-layer):**
   *   - Gọi từ: `InstructorPortalView.tsx`.
   *   - Gọi tới: `GET /api/v1/teach/exam-reviews/:attemptId/answers` (`apps/api/src/modules/teach/teach.routes.ts`).
   * **Đầu vào / Đầu ra (Input / Output):** Input: `attemptId`; Output: Danh sách câu hỏi kèm đáp án học viên & đáp án đúng.
   */
  getExamAttemptAnswers: (attemptId: string) =>
    httpRequest<{
      attemptId: string;
      examTitle: string;
      scorePct: number;
      questions: Array<{
        id: string;
        number: number;
        skillName: string;
        prompt: string;
        options: string[];
        correctIndex: number;
        selectedIndex: number | null;
        isCorrect: boolean;
        explanation: string;
      }>;
    }>(`/teach/exam-reviews/${encodeURIComponent(attemptId)}/answers`, {
      method: 'GET',
    }),

  /**
   * **Mục tiêu:** Gửi thông báo nhắc học cá nhân hóa (`AI_STUDY_REMINDER`) tới học viên đang chậm tiến độ hoặc có mức rủi ro bỏ học cao (`dropoutRiskScore`).
   * **Liên kết luồng (Cross-layer):**
   *   - Gọi từ: `InstructorPortalView.tsx`.
   *   - Gọi tới: `POST /api/v1/teach/enrollments/:enrollmentId/ai-reminder` (`apps/api/src/modules/teach/teach.routes.ts` — ghi vào `notifications` và cập nhật `enrollments.lastRemindedAt`).
   * **Đầu vào / Đầu ra (Input / Output):** Input: `enrollmentId`; Output: Thông tin thông báo vừa tạo (`notificationId`, `type`, `title`, `createdAt`).
   */
  sendAiPersonalizedReminder: (enrollmentId: string) =>
    httpRequest<{
      notificationId: string;
      enrollmentId: string;
      studentEmail?: string;
      type: 'AI_STUDY_REMINDER';
      reason?: string;
      reasonBadge?: string;
      title: string;
      message?: string;
      actionUrl?: string;
      createdAt: string;
      emailDelivered?: boolean;
      emailMode?: string;
    }>(`/teach/enrollments/${encodeURIComponent(enrollmentId)}/ai-reminder`, {
      method: 'POST',
    }),

  runStudyReminderSweep: (payload?: { cohortId?: string; forceIgnoreCooldown?: boolean }) =>
    httpRequest<{
      scannedCount: number;
      sentCount: number;
      skippedCount: number;
      smtpConfigured: boolean;
    }>('/teach/reminders/run-sweep', {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    }),

  getInstructorProfile: () =>
    httpRequest<InstructorProfileDto>('/teach/profile', {
      method: 'GET',
    }),

  updateInstructorProfile: (payload: UpdateInstructorProfilePayload) =>
    httpRequest<{
      updated: boolean;
      updatedAt: string;
      profile: Omit<InstructorProfileDto, 'stats'>;
    }>('/teach/profile', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  getInstructorCourses: () =>
    httpRequest<{
      courses: InstructorManagedCourseDto[];
      categories: Array<{ id: number; name: string; slug: string }>;
      availableSkills: Array<{ id: string; code: string; name: string }>;
    }>('/teach/courses', {
      method: 'GET',
    }),

  createInstructorCourse: (payload: CreateOrUpdateInstructorCoursePayload) =>
    httpRequest<{
      created: boolean;
      courseId: string;
      slug: string;
      initialCohortId?: string;
    }>('/teach/courses', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateInstructorCourse: (
    courseId: string,
    payload: Partial<CreateOrUpdateInstructorCoursePayload>
  ) =>
    httpRequest<{
      updated: boolean;
      courseId: string;
      updatedAt: string;
    }>(`/teach/courses/${encodeURIComponent(courseId)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  createCohortSession: (
    cohortId: string,
    payload: {
      title: string;
      aiSummaryMd?: string;
      scheduledStart?: string;
      durationMinutes?: number;
    }
  ) =>
    httpRequest<{
      created: boolean;
      session: ClassSession;
    }>(`/teach/cohorts/${encodeURIComponent(cohortId)}/sessions`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};

export interface InstructorProfileDto {
  id: string;
  email: string;
  fullName: string;
  phone: string;
  avatarUrl: string;
  bio: string;
  githubUrl: string;
  linkedinUrl: string;
  websiteUrl: string;
  headline: string;
  organization: string;
  yearsOfExperience: number;
  expertiseSummaryMd: string;
  stats: {
    assignedCoursesCount: number;
    assignedCohortsCount: number;
    totalStudentsCount: number;
    totalSessionsCount: number;
  };
}

export interface UpdateInstructorProfilePayload {
  fullName: string;
  headline: string;
  organization?: string;
  yearsOfExperience?: number;
  phone?: string;
  avatarUrl?: string;
  bio?: string;
  expertiseSummaryMd?: string;
  githubUrl?: string;
  linkedinUrl?: string;
  websiteUrl?: string;
}

export interface InstructorSyllabusLessonDto {
  order: number;
  title: string;
  summary: string;
}

export interface InstructorManagedCourseDto {
  id: string;
  slug: string;
  title: string;
  categoryId: number;
  categoryName: string;
  shortDescription: string;
  descriptionMd: string;
  thumbnailUrl: string;
  difficultyLevel: number;
  status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
  syllabusTemplate: InstructorSyllabusLessonDto[];
  skills: Array<{ id: string; code: string; name: string; role: string }>;
  cohortsCount: number;
  totalStudentsCount: number;
  updatedAt: string;
}

export interface CreateOrUpdateInstructorCoursePayload {
  title: string;
  categoryId?: number;
  categoryName?: string;
  shortDescription: string;
  descriptionMd?: string;
  thumbnailUrl?: string;
  difficultyLevel: number;
  status?: 'DRAFT' | 'PUBLISHED';
  syllabusTemplate: Array<{ order?: number; title: string; summary?: string }>;
  outcomeSkillCodes?: string[];
  prerequisiteSkillCodes?: string[];
  openInitialCohort?: boolean;
  initialCohortCode?: string;
  initialCohortStartDate?: string;
  initialCohortTuitionVnd?: number;
}
