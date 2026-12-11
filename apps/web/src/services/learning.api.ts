/**
 * ============================================================================
 * FILE: learning.api.ts
 * KIẾN TRÚC 3 TẦNG: Frontend (`apps/web`) — Service Không gian Học tập & Trợ giảng AI
 * ============================================================================
 * Vai trò:
 *   - Cung cấp toàn bộ API cho hành trình học tập của học viên:
 *     1. Bảng điều khiển cá nhân (`/me/dashboard`), thông báo (`/me/notifications/*`) và danh sách lớp đã ghi danh (`/me/enrollments`).
 *     2. Không gian lớp học (`/cohorts/:cohortId/workspace`), chi tiết buổi học replay (`/cohorts/:cohortId/sessions/:sessionId`)
 *        và đồng bộ tiến độ xem video (`PUT /sessions/:sessionId/progress`).
 *     3. Nộp bài Quiz cuối buổi (`POST /sessions/:sessionId/quiz-submit`), hỏi đáp thảo luận gắn mốc giây video (`/sessions/:sessionId/discussions`).
 *     4. Trợ giảng AI gắn ngữ cảnh bài giảng (`POST /ai/tutor/ask`).
 *
 * Liên kết chéo (Cross-layer):
 *   - Được gọi bởi: `StudentDashboardView.tsx`, `CohortWorkspaceView.tsx`, `SessionVideoRoomView.tsx`,
 *     `SessionPlayerQuizModal.tsx`, `AcademyContext.tsx`.
 *   - Gọi sang Backend: `apps/api/src/modules/learning/learning.routes.ts` (phối hợp `r2.service.ts`, `assessment.routes.ts`).
 *   - Kết nối tầng AI Service: `POST /api/v1/ai/tutor/ask` qua `askCourseTutorRag` (`apps/api/src/integrations/ragAi.service.ts`)
 *     và hợp đồng RAG microservice tại `apps/ai-service/src/api/routes/rag_chat.py` (`POST /api/v1/ai/tutor/ask`).
 * ============================================================================
 */

import { API_CONFIG, getAuthAccessToken, httpRequest } from './apiClient';
import {
  Course,
  Cohort,
  ClassSession,
  DiscussionThread,
  CohortMaterial,
  UpcomingTaskItem,
  OrderReceipt,
  Notification,
} from '../types/domain';
import { QuizEvaluationOutput } from '../utils/academyLogic';

export interface StreakCalendarDayDto {
  date: string;
  dayLabel: string;
  shortDate: string;
  active: boolean;
  isToday: boolean;
}

/** Dữ liệu tổng hợp cho màn hình Bảng điều khiển học viên (`StudentDashboardView`). */
export interface StudentDashboardSummaryResponse {
  resumeSession: ClassSession | null;
  upcomingTasks: UpcomingTaskItem[];
  streakDays: number;
  studiedToday?: boolean;
  streakAtRiskToday?: boolean;
  longestStreakDays?: number;
  totalActiveDays?: number;
  last7Days?: StreakCalendarDayDto[];
  sessions?: ClassSession[];
  notifications?: Notification[];
  attemptTrend?: {
    label: string;
    subLabel?: string;
    value: number;
    detailText?: string;
  }[];
}

/** Mục lục phân chương (Chapter) gắn mốc thời gian trên video bài giảng. */
export interface SessionChapterItem {
  sec: number;
  timeLabel: string;
  title: string;
  slideRange: string;
}

/** Trích dẫn học liệu đính kèm câu trả lời của Trợ giảng AI (khoảng thời gian video hoặc trang tài liệu theo từng tệp). */
export interface SessionAiTutorCitationItem {
  label: string;
  jumpSec?: number;
  startSec?: number;
  endSec?: number;
  slideLabel: string;
  sourceType?: string;
  attachmentId?: number;
  attachmentFileName?: string;
  pageNumber?: number;
  pageNumbers?: number[];
}

/** Một tin nhắn trong lịch sử hội thoại với Trợ giảng AI của buổi học, kèm trích dẫn mốc giây nhảy video. */
export interface SessionAiChatMessageItem {
  id: string;
  role: 'AI' | 'USER';
  content: string;
  citations?: SessionAiTutorCitationItem[];
}

/** Gói dữ liệu chi tiết một buổi học xem lại (Replay Room): video, phụ đề transcript, lịch sử AI Tutor, tài liệu, tóm tắt Quiz & thảo luận. */
export interface SessionDetailPayload {
  session: ClassSession;
  videoUrl: string;
  playbackType?: 'MP4' | 'HLS' | 'NONE';
  storageKey?: string;
  chapters?: SessionChapterItem[];
  aiChatHistory?: SessionAiChatMessageItem[];
  accessDenied?: boolean;
  isPlaceholder?: boolean;
  transcript: {
    id?: string;
    sec: number;
    startSec?: number;
    endSec?: number;
    timeLabel: string;
    rangeLabel?: string;
    speaker: string;
    text: string;
    slidePage?: number | null;
  }[];
  attachments: CohortMaterial[];
  quizSummary: {
    assessmentId: string;
    questionCount: number;
    passingScoreOutOf10: number;
    isCompleted: boolean;
    bestScorePercent?: number | null;
  };
  discussions: DiscussionThread[];
}

export const learningApi = {
  /**
   * **Mục tiêu:** Lấy dữ liệu tổng quan bảng điều khiển học viên (buổi đang Live, buổi học tiếp, lịch sắp tới, chuỗi ngày học streak, thông báo và biểu đồ điểm).
   * **Liên kết luồng (Cross-layer):**
   *   - Gọi từ: `AcademyContext.tsx`.
   *   - Gọi tới: `GET /api/v1/me/dashboard` (`apps/api/src/modules/learning/learning.routes.ts`).
   * **Đầu vào / Đầu ra (Input / Output):** Output: `Promise<StudentDashboardSummaryResponse>`.
   */
  getStudentDashboard: () =>
    httpRequest<StudentDashboardSummaryResponse>('/me/dashboard', {
      method: 'GET',
    }),

  /**
   * **Mục tiêu:** Alias của `getStudentDashboard` dành cho trang bảng điều khiển học viên.
   * **Liên kết luồng (Cross-layer):**
   *   - Gọi từ: `StudentDashboardView.tsx`.
   *   - Gọi tới: `GET /api/v1/me/dashboard` (`apps/api/src/modules/learning/learning.routes.ts`).
   * **Đầu vào / Đầu ra (Input / Output):** Output: `Promise<StudentDashboardSummaryResponse>`.
   */
  getDashboardSummary: () =>
    httpRequest<StudentDashboardSummaryResponse>('/me/dashboard', {
      method: 'GET',
    }),

  /**
   * **Mục tiêu:** Đánh dấu một thông báo cá nhân là đã đọc.
   * **Liên kết luồng (Cross-layer):**
   *   - Gọi từ: `AcademyContext.tsx`.
   *   - Gọi tới: `PATCH /api/v1/me/notifications/:notificationId/read` (`apps/api/src/modules/learning/learning.routes.ts` — bảng `notifications`).
   * **Đầu vào / Đầu ra (Input / Output):** Input: `notificationId`; Output: Trạng thái `isRead` và thời điểm đọc `readAt`.
   */
  markNotificationRead: (notificationId: string) =>
    httpRequest<{ id: string; isRead: boolean; readAt: string }>(
      `/me/notifications/${encodeURIComponent(notificationId)}/read`,
      { method: 'PATCH' }
    ),

  /**
   * **Mục tiêu:** Đánh dấu toàn bộ thông báo chưa đọc của người dùng hiện tại là đã đọc.
   * **Liên kết luồng (Cross-layer):**
   *   - Gọi từ: `AcademyContext.tsx`.
   *   - Gọi tới: `POST /api/v1/me/notifications/read-all` (`apps/api/src/modules/learning/learning.routes.ts`).
   * **Đầu vào / Đầu ra (Input / Output):** Output: `Promise<{ success: boolean; readAt: string }>`.
   */
  markAllNotificationsRead: () =>
    httpRequest<{ success: boolean; readAt: string }>('/me/notifications/read-all', {
      method: 'POST',
    }),

  /**
   * **Mục tiêu:** Gửi đánh giá sao (1-5) và nhận xét của học viên cho một đợt học đã ghi danh.
   * **Liên kết luồng (Cross-layer):**
   *   - Gọi từ: `CohortWorkspaceView.tsx`.
   *   - Gọi tới: `POST /api/v1/cohorts/:cohortId/reviews` (`apps/api/src/modules/learning/learning.routes.ts` — bảng `course_reviews`).
   * **Đầu vào / Đầu ra (Input / Output):** Input: `cohortId`, `rating`, `comment`; Output: Bản ghi đánh giá vừa lưu.
   */
  submitCohortReview: (cohortId: string, rating: number, comment: string) =>
    httpRequest<{ id: string; rating: number; comment: string; createdAt: string }>(
      `/cohorts/${encodeURIComponent(cohortId)}/reviews`,
      {
        method: 'POST',
        body: JSON.stringify({ rating, comment }),
      }
    ),

  /**
   * **Mục tiêu:** Lấy danh sách các đợt học đã ghi danh hợp lệ (`ACTIVE`/`COMPLETED`) cùng biên lai học phí tương ứng của học viên.
   * **Liên kết luồng (Cross-layer):**
   *   - Gọi từ: `StudentDashboardView.tsx`, `AcademyContext.tsx`.
   *   - Gọi tới: `GET /api/v1/me/enrollments` (`apps/api/src/modules/learning/learning.routes.ts` — tự đồng bộ lại từ `orders` `PAID` nếu cần).
   * **Đầu vào / Đầu ra (Input / Output):** Output: Danh sách `enrolledCohortIds`, chi tiết `cohorts` và `receipts`.
   */
  getMyEnrollments: () =>
    httpRequest<{ enrolledCohortIds: string[]; cohorts: Cohort[]; receipts: OrderReceipt[] }>(
      '/me/enrollments',
      { method: 'GET' }
    ),

  /**
   * **Mục tiêu:** Tải toàn bộ không gian học tập của một đợt học: danh sách buổi học, tài liệu, trạng thái mở khóa Kỳ thi cuối khóa.
   * **Liên kết luồng (Cross-layer):**
   *   - Gọi từ: `CohortWorkspaceView.tsx`.
   *   - Gọi tới: `GET /api/v1/cohorts/:cohortId/workspace` (`apps/api/src/modules/learning/learning.routes.ts`).
   *   - Backend kiểm tra chặt quyền truy cập (`STUDENT` đã ghi danh / `INSTRUCTOR` phụ trách / `ADMIN`; ném 403 `NOT_ENROLLED_IN_COHORT` nếu chưa ghi danh).
   * **Đầu vào / Đầu ra (Input / Output):** Input: `cohortId`; Output: Thông tin `cohort`, `course`, `sessions`, `materials`, `finalExamId`, `eligibleForFinalExam`.
   */
  getCohortWorkspace: (cohortId: string) =>
    httpRequest<{
      cohort: Cohort;
      course: Course;
      sessions: ClassSession[];
      materials: CohortMaterial[];
      finalExamId?: string;
      finalExamPassed?: boolean;
      finalExamAttempted?: boolean;
      eligibleForFinalExam?: boolean;
      requiredSessionsCount?: number;
      academicPolicy?: {
        sessionQuizPassPct: number;
        minVideoWatchPct: number;
        requiredSessionCompletionPct: number;
        finalExamPassPct: number;
        finalExamMaxAttempts: number;
        proctoringFlagRiskThreshold: number;
        autoIssueCertificate: boolean;
      };
      accessDenied?: boolean;
      isPlaceholder?: boolean;
    }>(`/cohorts/${encodeURIComponent(cohortId)}/workspace`, {
      method: 'GET',
    }),

  /**
   * **Mục tiêu:** Tải toàn bộ dữ liệu phòng học Xem lại (Replay) của một buổi học cụ thể: link video, phân chương, phụ đề, tài liệu, Quiz và lịch sử hỏi Trợ giảng AI.
   * **Liên kết luồng (Cross-layer):**
   *   - Gọi từ: `SessionVideoRoomView.tsx`.
   *   - Gọi tới: `GET /api/v1/cohorts/:cohortId/sessions/:sessionId` (`apps/api/src/modules/learning/learning.routes.ts`).
   * **Đầu vào / Đầu ra (Input / Output):** Input: `cohortId`, `sessionId`; Output: `Promise<SessionDetailPayload>`.
   */
  getSessionDetail: (cohortId: string, sessionId: string) =>
    httpRequest<SessionDetailPayload>(
      `/cohorts/${encodeURIComponent(cohortId)}/sessions/${encodeURIComponent(sessionId)}`,
      { method: 'GET' }
    ),

  /**
   * **Mục tiêu:** Đồng bộ vị trí xem video (`lastPositionSec`), mốc xem xa nhất (`maxWatchedSec`) và thời lượng video của học viên về CSDL để hỗ trợ Resume đa thiết bị.
   * **Liên kết luồng (Cross-layer):**
   *   - Gọi từ: `SessionVideoRoomView.tsx`, `AcademyContext.tsx` (gửi định kỳ khi người dùng xem hoặc tạm dừng video).
   *   - Gọi tới: `PUT /api/v1/sessions/:sessionId/progress` (`apps/api/src/modules/learning/learning.routes.ts` — cập nhật bảng `session_progress`).
   * **Đầu vào / Đầu ra (Input / Output):**
   *   - Input: `sessionId`, `lastPositionSec` (giây hiện tại), `completed?`, `durationSeconds?` (làm tròn nguyên giây nếu > 0).
   *   - Output: Bản ghi tiến độ đã lưu (`lastPositionSec`, `maxWatchedSec`, `isCompleted`, `savedAt`).
   */
  updateVideoProgress: (
    sessionId: string,
    lastPositionSec: number,
    completed?: boolean,
    durationSeconds?: number
  ) =>
    httpRequest<{
      sessionId: string;
      lastPositionSec: number;
      maxWatchedSec?: number;
      durationSeconds?: number;
      isCompleted?: boolean;
      savedAt: string;
      updatedSession?: ClassSession;
    }>(`/sessions/${encodeURIComponent(sessionId)}/progress`, {
      method: 'PUT',
      body: JSON.stringify({
        lastPositionSec,
        ...(completed !== undefined ? { completed } : {}),
        ...(typeof durationSeconds === 'number' && durationSeconds > 0
          ? { durationSeconds: Math.round(durationSeconds) }
          : {}),
      }),
    }),

  /**
   * **Mục tiêu:** Nộp bài Quiz trắc nghiệm cuối buổi học để chấm điểm tự động, cập nhật điểm năng lực kỹ năng (IRT) và đánh dấu hoàn thành buổi học nếu đạt ngưỡng.
   * **Liên kết luồng (Cross-layer):**
   *   - Gọi từ: `SessionPlayerQuizModal.tsx`, `AcademyContext.tsx`.
   *   - Gọi tới: `POST /api/v1/sessions/:sessionId/quiz-submit` (`apps/api/src/modules/learning/learning.routes.ts` -> dùng chung engine `gradeAndRecordAssessmentSubmission` ở `assessment.routes.ts`).
   * **Đầu vào / Đầu ra (Input / Output):** Input: `sessionId`, `answers` (mảng chỉ số đáp án đã chọn); Output: `Promise<QuizEvaluationOutput>`.
   */
  submitSessionQuiz: (sessionId: string, answers: number[]) =>
    httpRequest<QuizEvaluationOutput>(
      `/sessions/${encodeURIComponent(sessionId)}/quiz-submit`,
      {
        method: 'POST',
        body: JSON.stringify({ answers }),
      }
    ),

  /**
   * **Mục tiêu:** Đặt câu hỏi cho Trợ giảng AI (RAG Course Tutor) ngay trong lúc xem video hoặc học trực tiếp, nhận giải đáp kèm trích dẫn chính xác mốc giây video & trang slide.
   * **Liên kết luồng (Cross-layer):**
   *   - Gọi từ: `SessionVideoRoomView.tsx`, `SessionPlayerQuizModal.tsx`.
   *   - Gọi tới: `POST /api/v1/ai/tutor/ask` (`apps/api/src/modules/learning/learning.routes.ts`)
   *     -> gọi `askCourseTutorRag` (`apps/api/src/integrations/ragAi.service.ts`) truy xuất Hybrid Dense + Lexical RRF trên `knowledge_chunks` của buổi học kết hợp Gemini LLM (cùng chuẩn hợp đồng với `POST /api/v1/ai/tutor/ask` trong `apps/ai-service/src/api/routes/rag_chat.py`), đồng thời lưu lịch sử vào `chat_sessions` & `chat_messages`.
   * **Đầu vào / Đầu ra (Input / Output):**
   *   - Input: `sessionId`, `question`, `currentTimestampSec?` (mốc giây video đang dừng để AI ưu tiên ngữ cảnh xung quanh).
   *   - Output: Câu trả lời Markdown `answerMd`, chủ đề nhận diện `detectedTopic` và mảng trích dẫn `citations` (`jumpSec`, `slideLabel`).
   */
  askSessionAiTutor: (
    sessionId: string,
    question: string,
    currentTimestampSec?: number,
    chatHistory?: { role: 'user' | 'assistant'; content: string }[]
  ) =>
    httpRequest<{
      answerMd: string;
      detectedTopic?: string;
      epistemicMode?: string;
      citations: SessionAiTutorCitationItem[];
    }>('/ai/tutor/ask', {
      method: 'POST',
      body: JSON.stringify({
        sessionId,
        question,
        currentTimestampSec,
        ...(chatHistory && chatHistory.length > 0 ? { chatHistory } : {}),
      }),
    }),

  /**
   * **Mục tiêu:** Lấy danh sách các chủ đề hỏi đáp (Q&A Discussions) gắn mốc thời gian của một buổi học.
   * **Liên kết luồng (Cross-layer):**
   *   - Gọi từ: `SessionVideoRoomView.tsx`, `AcademyContext.tsx`.
   *   - Gọi tới: `GET /api/v1/sessions/:sessionId/discussions` (`apps/api/src/modules/learning/learning.routes.ts` — bảng `discussion_threads`, `discussion_posts`).
   * **Đầu vào / Đầu ra (Input / Output):** Input: `sessionId`; Output: `Promise<DiscussionThread[]>`.
   */
  getSessionDiscussions: (sessionId: string) =>
    httpRequest<DiscussionThread[]>(
      `/sessions/${encodeURIComponent(sessionId)}/discussions`,
      { method: 'GET' }
    ),

  /**
   * **Mục tiêu:** Tạo một câu hỏi thảo luận mới gắn vào mốc thời gian video cụ thể của buổi học (Backend có thể sinh kèm gợi ý trả lời từ AI).
   * **Liên kết luồng (Cross-layer):**
   *   - Gọi từ: `SessionVideoRoomView.tsx`, `AcademyContext.tsx`.
   *   - Gọi tới: `POST /api/v1/sessions/:sessionId/discussions` (`apps/api/src/modules/learning/learning.routes.ts`).
   * **Đầu vào / Đầu ra (Input / Output):** Input: `sessionId`, `contentMd`, `videoTimestampSec`, `title?`; Output: `threadId`, `status` và object `thread`.
   */
  createSessionQuestion: (
    sessionId: string,
    contentMd: string,
    videoTimestampSec: number,
    title?: string
  ) =>
    httpRequest<{
      threadId: string;
      status: string;
      videoTimestampSec: number;
      thread?: DiscussionThread;
    }>(`/sessions/${encodeURIComponent(sessionId)}/discussions`, {
      method: 'POST',
      body: JSON.stringify({ title, contentMd, videoTimestampSec }),
    }),

  getPersonalizedCourseRecommendations: (topK = 4, includeEnrolled = false) =>
    httpRequest<{
      recommendations: PersonalizedCourseRecommendationItem[];
      learnerContext: LearnerRecommendationContext;
    }>(
      `/me/recommendations/courses?topK=${encodeURIComponent(String(topK))}&includeEnrolled=${includeEnrolled ? 'true' : 'false'}`,
      { method: 'GET' }
    ),

  trackLearnerInteraction: (payload: {
    interactionType:
      | 'COURSE_VIEW'
      | 'SEARCH_QUERY'
      | 'CATEGORY_FILTER'
      | 'SKILL_FILTER'
      | 'ADVISOR_INQUIRY'
      | 'RECOMMENDATION_CLICK'
      | 'CAREER_GOAL_UPDATE'
      | 'VIDEO_WATCH_PROGRESS'
      | 'QUIZ_ATTEMPT_SUBMIT'
      | 'TUTOR_QUESTION'
      | 'REMINDER_ACTED';
    courseIdOrSlug?: string | number;
    cohortId?: number;
    sessionId?: number;
    queryText?: string;
    weight?: number;
    metadata?: Record<string, unknown>;
  }) =>
    httpRequest<{ success: boolean; recorded: boolean }>('/interactions/track', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  markNotificationActed: (notificationId: string) =>
    httpRequest<{
      id: string;
      isRead: boolean;
      readAt: string;
      actedAt: string;
      attributedCount: number;
    }>(`/me/notifications/${encodeURIComponent(notificationId)}/act`, {
      method: 'POST',
    }),

  getPersonalizedStudyRecommendations: () =>
    httpRequest<PersonalizedStudyPlanResponse>('/me/study-recommendations', {
      method: 'GET',
    }),
};

export interface PersonalizedStudyActivityItem {
  id: string;
  type: 'REMEDIAL_REVIEW' | 'RESUME_VIDEO' | 'NEXT_MILESTONE';
  priorityOrder: number;
  urgencyBadgeVi: string;
  cohortId: string;
  cohortCode: string;
  courseTitle: string;
  sessionId?: string;
  sessionOrder?: number;
  sessionTitle?: string;
  assessmentId?: string;
  headlineVi: string;
  reasonVi: string;
  skillCode?: string;
  skillName?: string;
  currentSkillScore?: number;
  targetSkillScore?: number;
  wrongQuestionsCount?: number;
  bestQuizScorePct?: number | null;
  missedPromptPreview?: string;
  reviewJumpSec?: number;
  reviewTimestampLabel?: string;
  slideLabel?: string;
  estimatedMinutes: number;
  primaryActionLabelVi: string;
  primaryActionUrl: string;
  secondaryActionLabelVi?: string;
  secondaryActionUrl?: string;
}

export interface PersonalizedStudyPlanResponse {
  generatedAt: string;
  summary: {
    totalActivities: number;
    remedialCount: number;
    resumeVideoCount: number;
    milestoneCount: number;
    weakSkillsCount: number;
    highestRiskLevel: 'LOW' | 'MEDIUM' | 'HIGH';
    activeCohortsCount: number;
  };
  activities: PersonalizedStudyActivityItem[];
}

export interface PersonalizedCourseRecommendationItem {
  courseId: string;
  slug: string;
  title: string;
  category: string;
  shortDescription: string;
  thumbnailUrl?: string | null;
  difficultyLevel: number;
  ratingAvg: number;
  reviewCount: number;
  enrolledStudentsCount: number;
  rawScore: number;
  matchScorePct: number;
  recommendationStage:
    | 'FOUNDATION_START'
    | 'SKILL_GAP_BRIDGE'
    | 'CAREER_ADVANCEMENT'
    | 'TRENDING_EXPLORATION';
  stageBadgeVi: string;
  scoreBreakdown: {
    semanticFitPct: number;
    skillGapPct: number;
    prerequisiteFitPct: number;
    behaviorAffinityPct: number;
  };
  targetSkillsToGain: string[];
  prerequisiteStatus: {
    satisfied: boolean;
    summaryVi: string;
  };
  explanationVi: string;
  recommendedCohort: {
    id: string;
    code: string;
    name: string;
    startDate: string;
    tuitionVnd: number;
    scheduleLabel: string;
    remainingSeats: number;
  } | null;
}

export interface LearnerRecommendationContext {
  hasCareerGoal: boolean;
  careerGoal: string;
  bio: string;
  completedCoursesCount: number;
  enrolledCoursesCount: number;
  trackedInteractionsCount: number;
  cvSkillsCount: number;
  engineSource: 'AI_SERVICE_NEURAL_V2' | 'LOCAL_HYBRID_V2';
}

/** Alias tương thích ngược cho `learningApi`. */
export const studentLearningApi = learningApi;
