/**
 * ============================================================================
 * TỆP: apps/api/src/modules/learning/learning.routes.ts
 * VAI TRÒ TRONG KIẾN TRÚC 3 TẦNG:
 *   - Tầng Backend (`apps/api`) — Module Không gian Học tập, Xem lại bài giảng (Replay),
 *     Đồng bộ tiến độ video, Trợ giảng AI trong lớp & Phòng học trực tuyến LiveKit + SSE.
 *   - Kết nối trực tiếp mọi tương tác hàng ngày của Học viên sau khi mua khóa học:
 *     1. Bảng điều khiển cá nhân (`/me/dashboard`), thông báo (`/me/notifications/*`),
 *        danh sách lớp đã ghi danh (`/me/enrollments`) kèm tự vá enrollment từ đơn đã PAID.
 *     2. Không gian lớp học (`/cohorts/:cohortId/workspace`) & chi tiết buổi học xem lại
 *        (`/cohorts/:cohortId/sessions/:sessionId`) với tài liệu tải về, phụ đề & thảo luận Q&A.
 *     3. Lưu tiến độ xem video (`PUT /sessions/:sessionId/progress`) kèm tự đồng bộ thời lượng thật
 *        từ thẻ `<video>` HTML5, và nộp Quiz cuối buổi (`POST /sessions/:sessionId/quiz-submit`)
 *        dùng chung bộ chấm bài `gradeAndRecordAssessmentSubmission()` (`assessment.routes.ts`).
 *     4. Hỏi **Trợ giảng AI khóa học (`POST /ai/tutor/ask`)** gọi `askCourseTutorRag()`
 *        (`apps/api/src/integrations/ragAi.service.ts` — Hybrid RRF trên học liệu `ENROLLED_ONLY`
 *        + Guardrail chống hỏi chéo môn + Gemini đa model -> Deterministic RAG; tương đồng hợp đồng
 *        `aiServiceClient.askSessionTutor` tới `apps/ai-service/src/api/routes/rag_chat.py`).
 *     5. **Phòng học trực tuyến LiveKit + SSE (`/live/sessions/*`)**: kiểm tra quyền vào lớp,
 *        điểm danh tự động `attendedLive`, ký phát JWT LiveKit SFU (`livekit.service.ts`),
 *        mở luồng SSE thời gian thực (`liveRoom.helpers.ts`), giơ tay, thả reaction, WebRTC signaling,
 *        đồng bộ media dự phòng, xác thực link Diễn giả khách mời JWT, tiếp nhận LiveKit Egress Webhook
 *        và cấp Presigned PUT URL upload bản ghi trực tiếp lên Cloudflare R2.
 *
 * LIÊN KẾT CHÉO (CROSS-LAYER):
 *   - Nhận gọi từ Frontend `apps/web/src/services/learning.api.ts` (toàn bộ 20+ hàm `learningApi.*`).
 *   - Đọc/Ghi bảng DB: `enrollments`, `cohorts`, `courses`, `class_sessions`, `session_progress`,
 *     `session_attachments`, `assessments`, `assessment_items`, `assessment_attempts`,
 *     `student_skill_states`, `skills`, `course_skills`, `categories`, `notifications`,
 *     `discussion_threads`, `discussion_posts`, `user_profiles`, `accounts`, `knowledge_chunks`,
 *     `chat_sessions`, `chat_messages`, `orders`, `payment_transactions`, `course_reviews`.
 *   - Gọi tiếp sang: `ragAi.service.ts`, `livekit.service.ts`, `r2.service.ts`, `liveRoom.helpers.ts`,
 *     `order.routes.ts` (`reconcileUnmatchedSepayTransactions`), `assessment.routes.ts` (`gradeAndRecordAssessmentSubmission`).
 * ============================================================================
 */
import { Router } from 'express';
import { eq, and, desc, asc, inArray } from 'drizzle-orm';
import { z } from 'zod';
import jwt from 'jsonwebtoken';
import { db } from '../../db/index.js';
import { logger } from '../../config/logger.js';
import {
  computeRequiredSessionsCount,
  getAcademicCompletionPolicy,
} from '../../config/academicPolicy.js';
import {
  enrollments,
  cohorts,
  courses,
  classSessions,
  sessionProgress,
  sessionAttachments,
  sessionSubtitles,
  assessments,
  assessmentItems,
  assessmentAttempts,
  studentSkillStates,
  skills,
  courseSkills,
  categories,
  notifications,
  discussionThreads,
  discussionPosts,
  userProfiles,
  accounts,
  knowledgeChunks,
  chatSessions,
  chatMessages,
  orders,
  paymentTransactions,
  courseReviews,
} from '../../db/schema/index.js';
import { sql } from 'drizzle-orm';
import { requireAuth, optionalAuth } from '../../middlewares/auth.js';
import { validate } from '../../middlewares/validate.js';
import { askCourseTutorRag } from '../../integrations/ragAi.service.js';
import {
  buildGroundedTutorCitations,
  parseWebVttCues,
  splitTranscriptIntoSubtitleCues,
  type TutorCitationDto,
} from '../../integrations/ragPresentation.js';
import { aiServiceClient } from '../../integrations/aiService.client.js';
import { env } from '../../config/env.js';
import {
  resolveCohort,
  resolveSession,
  normalizeMasteryScore,
  formatScheduleLabels,
  buildInstructorStaffMap,
} from '../../db/helpers.js';
import {
  createLiveKitToken,
  createGuestSpeakerToken,
  getWebhookReceiver,
} from '../../integrations/livekit.service.js';
import {
  resolvePlayableVideoSource,
  getLiveRoomState,
  broadcastLiveRoomEvent,
  markParticipantJoinedRoom,
  registerLiveRoomClient,
  setHandRaiseState,
  addLiveReaction,
  upvoteLiveDiscussion,
  updateLiveRecordingState,
  updateHostMediaState,
  relayWebRtcSignal,
  relayLiveAudioChunk,
} from './liveRoom.helpers.js';
import {
  getR2PublicObjectUrl,
  isR2Configured,
  createR2PresignedPutUrl,
} from '../../integrations/r2.service.js';
import { reconcileUnmatchedSepayTransactions } from '../order/order.routes.js';
import { gradeAndRecordAssessmentSubmission } from '../assessment/assessment.routes.js';
import {
  getPersonalizedCourseRecommendations,
  recordLearnerInteraction,
} from '../../integrations/courseRecommendation.service.js';
import {
  attributeReminderActedForStudent,
  getPersonalizedStudyPlan,
  recomputeAndPersistCohortEnrollmentRisk,
} from '../../integrations/learningAnalytics.service.js';
import { inferTechnicalTopicVi } from '../../integrations/academyAnalytics.service.js';

export const learningRouter = Router();

const lastVideoProgressTrackMap = new Map<string, number>();

function formatSecondsToMmSs(sec: number | null | undefined): string {
  const s = Math.max(0, Math.floor(sec || 0));
  const mm = String(Math.floor(s / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function inferMaterialFileType(
  fileName: string,
  mimeType: string
): 'VIDEO' | 'SLIDE' | 'PDF' | 'REPO' | 'NOTEBOOK' {
  const lower = fileName.toLowerCase();
  const lowerMime = (mimeType || '').toLowerCase();
  if (
    lowerMime.startsWith('video/') ||
    lower.endsWith('.mp4') ||
    lower.endsWith('.webm') ||
    lower.endsWith('.m3u8') ||
    lower.includes('video')
  ) {
    return 'VIDEO';
  }
  if (lower.endsWith('.ipynb') || lower.includes('notebook')) return 'NOTEBOOK';
  if (lower.includes('github') || lower.endsWith('.zip') || lower.includes('repo')) return 'REPO';
  if (lower.includes('slide') || lower.endsWith('.pptx')) return 'SLIDE';
  if (lowerMime.includes('pdf') || lower.endsWith('.pdf')) return 'PDF';
  return 'PDF';
}

export function buildAttachmentDownloadUrl(r2ObjectKey: string): string {
  const raw = (r2ObjectKey || '').trim();
  if (!raw) return '';
  if (raw.startsWith('http://') || raw.startsWith('https://') || raw.startsWith('/')) {
    return raw;
  }
  const cleanKey = raw.replace(/^\/+/, '');
  const r2Domain = (env.R2_PUBLIC_DOMAIN || '').replace(/\/+$/, '');
  const isRealR2Domain =
    Boolean(r2Domain) &&
    !r2Domain.includes('media.yourdomain.com') &&
    !r2Domain.includes('cdn.3t.edu.vn') &&
    !/^materials\/(ai|py|swe|data)-k0/i.test(cleanKey);

  if (isRealR2Domain) {
    return `${r2Domain}/${cleanKey}`;
  }
  return `/api/v1/sessions/attachments/download?key=${encodeURIComponent(cleanKey)}`;
}

/** Kiểm tra quyền truy cập dữ liệu buổi học theo đợt học (`ADMIN` luôn hợp lệ, `INSTRUCTOR` phải đúng lớp, `STUDENT` phải đã ghi danh `ACTIVE`/`COMPLETED`). */
async function assertSessionCohortAccess(params: {
  cohortId: number;
  userId: number;
  userRole: string;
}): Promise<boolean> {
  const role = String(params.userRole || '').trim().toUpperCase();
  if (role === 'ADMIN') return true;
  if (role === 'INSTRUCTOR') {
    const [cohort] = await db
      .select()
      .from(cohorts)
      .where(eq(cohorts.id, params.cohortId))
      .limit(1);
    return Boolean(cohort && cohort.instructorId === params.userId);
  }
  await ensureEnrollmentsForPaidOrders(params.userId);
  const [enr] = await db
    .select()
    .from(enrollments)
    .where(
      and(
        eq(enrollments.accountId, params.userId),
        eq(enrollments.cohortId, params.cohortId),
        inArray(enrollments.status, ['ACTIVE', 'COMPLETED'])
      )
    )
    .limit(1);
  return Boolean(enr);
}

export async function buildFormattedDiscussions(
  sessionId: number,
  sessionOrder: number,
  sessionTitle: string,
  cohortIdStr?: string
) {
  const threads = await db
    .select({
      id: discussionThreads.id,
      sessionId: discussionThreads.sessionId,
      title: discussionThreads.title,
      videoTimestampSec: discussionThreads.videoTimestampSec,
      isResolved: discussionThreads.isResolved,
      createdAt: discussionThreads.createdAt,
      authorId: discussionThreads.authorId,
      authorName: userProfiles.fullName,
    })
    .from(discussionThreads)
    .leftJoin(userProfiles, eq(discussionThreads.authorId, userProfiles.accountId))
    .where(eq(discussionThreads.sessionId, sessionId))
    .orderBy(desc(discussionThreads.createdAt));

  const posts = await db
    .select({
      id: discussionPosts.id,
      threadId: discussionPosts.threadId,
      authorId: discussionPosts.authorId,
      contentMd: discussionPosts.contentMd,
      isAiGenerated: discussionPosts.isAiGenerated,
      isInstructorVerified: discussionPosts.isInstructorVerified,
      createdAt: discussionPosts.createdAt,
      authorName: userProfiles.fullName,
      authorRole: accounts.role,
    })
    .from(discussionPosts)
    .leftJoin(userProfiles, eq(discussionPosts.authorId, userProfiles.accountId))
    .leftJoin(accounts, eq(discussionPosts.authorId, accounts.id))
    .orderBy(asc(discussionPosts.createdAt));

  return threads.map((t) => {
    const threadPosts = posts.filter((p) => p.threadId === t.id);
    const firstUserPost = threadPosts.find((p) => !p.isAiGenerated);
    const aiPost = threadPosts.find((p) => p.isAiGenerated);
    const tsSec = t.videoTimestampSec ?? 0;

    return {
      id: String(t.id),
      cohortId: cohortIdStr || '',
      sessionId: String(t.sessionId),
      sessionOrder,
      sessionTitle: `Buổi ${sessionOrder}: ${sessionTitle}`,
      authorName: t.authorName || '',
      title: t.title,
      questionTitle: t.title,
      questionBody: firstUserPost?.contentMd || t.title,
      contentMd: firstUserPost?.contentMd || t.title,
      videoTimestampSec: tsSec,
      timestampSec: tsSec,
      timestampLabel: formatSecondsToMmSs(tsSec),
      isResolved: t.isResolved,
      createdAt: t.createdAt.toISOString(),
      aiSuggestedAnswer: aiPost?.contentMd,
      hasAiSuggestion: Boolean(aiPost),
      verifiedByStaff: Boolean(aiPost?.isInstructorVerified || t.isResolved),
      replies: threadPosts.map((p) => ({
        id: String(p.id),
        authorName: p.isAiGenerated ? 'Trợ giảng AI 3T' : p.authorName || '',
        authorRole: (p.isAiGenerated
          ? 'AI_TUTOR'
          : p.authorRole === 'INSTRUCTOR' || p.authorRole === 'ADMIN'
            ? 'INSTRUCTOR'
            : 'STUDENT') as 'STUDENT' | 'INSTRUCTOR' | 'AI_TUTOR',
        role: p.isAiGenerated ? 'AI_TUTOR' : p.authorRole || 'INSTRUCTOR',
        content: p.contentMd,
        contentMd: p.contentMd,
        isAiGenerated: p.isAiGenerated,
        isInstructorVerified: p.isInstructorVerified,
        isVerifiedByStaff: p.isInstructorVerified,
        isOfficialVerify: p.isInstructorVerified,
        createdAt: p.createdAt.toISOString(),
      })),
    };
  });
}

function mapClassSessionDto(
  s: typeof classSessions.$inferSelect,
  opts: {
    hostInstructorName?: string;
    isCompleted?: boolean;
    lastPositionSec?: number;
    maxWatchedSec?: number;
    attachmentsCount?: number;
    assessmentId?: string;
    quizScore?: number | null;
    quizQuestions?: Array<{
      id: string;
      question: string;
      options: string[];
      correctIndex?: number;
      explanation?: string;
    }>;
    aiCitations?: Array<{
      timestampSec: number;
      timestampLabel: string;
      topic: string;
      snippet: string;
    }>;
  } = {}
) {
  const isCompleted = Boolean(opts.isCompleted);
  const quizScore = opts.quizScore ?? (isCompleted ? 100 : null);
  const quizStatus: 'PASSED' | 'PENDING' | 'NOT_STARTED' = isCompleted
    ? 'PASSED'
    : quizScore !== null && quizScore !== undefined
      ? 'PENDING'
      : 'NOT_STARTED';

  const cleanTitle = (s.title || '').replace(/^Buổi\s+\d+\s*(?:\([^)]*\))?\s*:\s*/i, '').trim() || s.title;
  const hasSavedVideo = Boolean((s.videoR2Key || '').trim());
  const effectiveStatus: 'LIVE' | 'SCHEDULED' | 'REPLAY_READY' =
    s.status === 'REPLAY_READY' && !hasSavedVideo
      ? 'SCHEDULED'
      : (s.status as 'LIVE' | 'SCHEDULED' | 'REPLAY_READY');

  if (s.status === 'REPLAY_READY' && !hasSavedVideo) {
    // Auto-heal in background if a test livestream was closed without saving any video
    db.update(classSessions)
      .set({ status: 'SCHEDULED', updatedAt: new Date() })
      .where(eq(classSessions.id, s.id))
      .catch((err) =>
        logger.error({ err, sessionId: s.id }, 'Auto-heal REPLAY_READY status failed')
      );
  }

  return {
    id: String(s.id),
    cohortId: String(s.cohortId),
    sessionOrder: s.sessionOrder,
    title: cleanTitle,
    descriptionMd: s.descriptionMd || '',
    activityTags: (s.activityTags || ['THEORY', 'LIVE_CODING']) as Array<
      'THEORY' | 'LIVE_CODING' | 'EXERCISE_REVIEW' | 'WORKSHOP'
    >,
    hostInstructorName: opts.hostInstructorName || '',
    scheduledStart: s.scheduledStart ? s.scheduledStart.toISOString() : '',
    scheduledEnd: s.scheduledEnd ? s.scheduledEnd.toISOString() : '',
    status: effectiveStatus,
    videoR2Key: effectiveStatus === 'REPLAY_READY' ? s.videoR2Key || '' : '',
    videoProvider: (s.videoProvider || 'R2_HLS_AES128') as 'R2_HLS_AES128' | 'BUNNY_STREAM',
    livekitRoomName: s.livekitRoomName,
    durationSeconds: s.durationSeconds || 5400,
    durationMinutes: Math.max(1, Math.round((s.durationSeconds || 5400) / 60)),
    isCompleted,
    lastPositionSec: opts.lastPositionSec ?? 0,
    maxWatchedSec: Math.max(opts.maxWatchedSec ?? 0, opts.lastPositionSec ?? 0),
    aiSummaryMd: s.aiSummaryMd || '',
    attachmentsCount: opts.attachmentsCount ?? 0,
    assessmentId: opts.assessmentId,
    hasQuiz: Boolean(opts.assessmentId),
    quizId: opts.assessmentId || `quiz-sess-${s.id}`,
    quizTitle: `Trắc nghiệm củng cố Buổi ${s.sessionOrder}`,
    quizStatus,
    quizScore,
    quizQuestions: opts.quizQuestions || [],
    aiCitations: opts.aiCitations || [],
    guestJoinUrl:
      effectiveStatus === 'LIVE' ? `https://3t.edu.vn/live/guest/${s.id}` : undefined,
  };
}

/**
 * Tự vá quyền ghi danh (`enrollments`) cho các đơn hàng đã `PAID` nhưng chưa kịp tạo bản ghi enrollment,
 * đồng thời chạy đối soát giao dịch SePay chưa khớp (`reconcileUnmatchedSepayTransactions`) trước khi tải dữ liệu học tập.
 */
async function ensureEnrollmentsForPaidOrders(accountId: number) {
  await reconcileUnmatchedSepayTransactions();

  const [paidOrders, existingEnrollments] = await Promise.all([
    db
      .select()
      .from(orders)
      .where(and(eq(orders.accountId, accountId), eq(orders.status, 'PAID')))
      .orderBy(desc(orders.paidAt), desc(orders.createdAt)),
    db
      .select({
        cohortId: enrollments.cohortId,
        status: enrollments.status,
      })
      .from(enrollments)
      .where(eq(enrollments.accountId, accountId)),
  ]);

  const existingCohortIds = new Set(existingEnrollments.map((e) => e.cohortId));
  const missingOrders = paidOrders.filter((ord) => !existingCohortIds.has(ord.cohortId));

  if (missingOrders.length > 0) {
    const insertedCohortIds = new Set<number>();
    for (const ord of missingOrders) {
      if (insertedCohortIds.has(ord.cohortId)) continue;
      insertedCohortIds.add(ord.cohortId);
      await db
        .insert(enrollments)
        .values({
          accountId,
          cohortId: ord.cohortId,
          orderId: ord.id,
          status: 'ACTIVE',
          enrolledAt: ord.paidAt || ord.createdAt || new Date(),
        })
        .onConflictDoNothing();

      await db
        .update(cohorts)
        .set({
          enrolledCount: sql`(SELECT COUNT(*)::int FROM enrollments WHERE cohort_id = ${ord.cohortId} AND status <> 'REVOKED')`,
          updatedAt: new Date(),
        })
        .where(eq(cohorts.id, ord.cohortId));
    }
  }

  return paidOrders;
}

/**
 * Route `GET /api/v1/sessions/attachments/download` — Tải tài liệu học tập (chuyển hướng R2 hoặc xuất Handout tổng hợp từ `knowledge_chunks`).
 * - **Liên kết luồng:** Kiểm tra ghi danh lớp trước khi cấp tài liệu (`assertSessionCohortAccess`). Đọc `session_attachments`, `class_sessions`, `knowledge_chunks`.
 */
// 3.0 GET /sessions/attachments/download — Serves R2 redirect or real lecture handout Markdown/Text
learningRouter.get('/sessions/attachments/download', requireAuth, async (req, res, next) => {
  try {
    const key = String(req.query.key || '').trim();
    if (!key) {
      res.status(400).json({ message: 'Thiếu đường dẫn tài liệu (key)' });
      return;
    }

    const [att] = await db
      .select()
      .from(sessionAttachments)
      .where(eq(sessionAttachments.r2ObjectKey, key))
      .limit(1);

    if (att) {
      const [sess] = await db
        .select()
        .from(classSessions)
        .where(eq(classSessions.id, att.sessionId))
        .limit(1);

      if (sess) {
        const allowed = await assertSessionCohortAccess({
          cohortId: sess.cohortId,
          userId: req.user!.id,
          userRole: req.user!.role,
        });
        if (!allowed) {
          res.status(403).json({
            code: 'NOT_ENROLLED_IN_COHORT',
            message: 'Bạn cần ghi danh vào khóa học để tải tài liệu này.',
          });
          return;
        }

        const chunks = await db
          .select()
          .from(knowledgeChunks)
          .where(eq(knowledgeChunks.sessionId, sess.id))
          .orderBy(asc(knowledgeChunks.chunkIndex));

        const docText = [
          `===================================================================`,
          `3T AI ACADEMY — TÀI LIỆU HỌC TẬP CHÍNH THỨC`,
          `Buổi ${sess.sessionOrder}: ${sess.title}`,
          `Tệp: ${att.fileName}`,
          `===================================================================`,
          ``,
          `1. MỤC TIÊU & MÔ TẢ TRỌNG TÂM:`,
          sess.descriptionMd || 'Tài liệu thực hành chuyên sâu theo buổi học.',
          ``,
          `2. TÓM TẮT KIẾN THỨC CỐT LÕI:`,
          ...(chunks.length > 0
            ? chunks.map((c, idx) => `--- Phần ${idx + 1} ---\n${c.content}`)
            : [sess.aiSummaryMd || 'Nội dung slide giảng dạy trực tiếp tại lớp.']),
          ``,
        ].join('\n');

        const safeDownloadName = att.fileName.replace(/\.pdf$/i, '') + '_Handout.txt';
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${encodeURIComponent(safeDownloadName)}"`
        );
        res.send(docText);
        return;
      }
    }

    if (isR2Configured()) {
      res.redirect(getR2PublicObjectUrl(key));
      return;
    }

    res.status(404).json({ message: 'Không tìm thấy tệp tài liệu yêu cầu' });
  } catch (err) {
    next(err);
  }
});

/**
 * Routes `PATCH /api/v1/me/notifications/:notificationId/read` & `POST /api/v1/me/notifications/read-all`
 * — Đánh dấu đã đọc 1 hoặc tất cả thông báo cá nhân (`learningApi.markNotificationRead`, `markAllNotificationsRead`). Ghi bảng `notifications`.
 */
// 3.0B Notification Read State Endpoints
learningRouter.patch('/me/notifications/:notificationId/read', requireAuth, async (req, res, next) => {
  try {
    const notifId = Number(req.params.notificationId);
    const now = new Date();
    await db
      .update(notifications)
      .set({ isRead: true, readAt: now })
      .where(
        and(eq(notifications.id, notifId), eq(notifications.recipientId, req.user!.id))
      );
    res.json({ id: String(notifId), isRead: true, readAt: now.toISOString() });
  } catch (err) {
    next(err);
  }
});

learningRouter.post('/me/notifications/read-all', requireAuth, async (req, res, next) => {
  try {
    const now = new Date();
    await db
      .update(notifications)
      .set({ isRead: true, readAt: now })
      .where(eq(notifications.recipientId, req.user!.id));
    res.json({ success: true, readAt: now.toISOString() });
  } catch (err) {
    next(err);
  }
});

/**
 * Route `POST /api/v1/cohorts/:cohortId/reviews` — Học viên đã ghi danh gửi/cập nhật đánh giá sao & nhận xét khóa học.
 * - **Liên kết luồng:** Frontend gọi từ `learningApi.submitCohortReview()`. Đọc `cohorts`, `enrollments`; ghi `course_reviews`.
 */
// 3.0C Course Review Submission (Enrolled Students Only)
const submitCourseReviewSchema = z.object({
  rating: z.number().int().min(1).max(5),
  comment: z.string().min(5).max(2000),
});

learningRouter.post(
  '/cohorts/:cohortId/reviews',
  requireAuth,
  validate(submitCourseReviewSchema),
  async (req, res, next) => {
    try {
      const cohort = await resolveCohort(req.params.cohortId);
      if (!cohort) {
        res.status(404).json({ code: 'COHORT_NOT_FOUND', message: 'Không tìm thấy đợt học' });
        return;
      }

      const [enr] = await db
        .select()
        .from(enrollments)
        .where(
          and(
            eq(enrollments.accountId, req.user!.id),
            eq(enrollments.cohortId, cohort.id),
            inArray(enrollments.status, ['ACTIVE', 'COMPLETED'])
          )
        )
        .limit(1);

      if (!enr) {
        res.status(403).json({
          code: 'NOT_ENROLLED_IN_COHORT',
          message: 'Chỉ học viên đã ghi danh vào đợt học mới được gửi đánh giá.',
        });
        return;
      }

      const [saved] = await db
        .insert(courseReviews)
        .values({
          courseId: cohort.courseId,
          cohortId: cohort.id,
          accountId: req.user!.id,
          rating: req.body.rating,
          comment: req.body.comment.trim(),
          isPublic: true,
        })
        .onConflictDoUpdate({
          target: [courseReviews.cohortId, courseReviews.accountId],
          set: {
            rating: req.body.rating,
            comment: req.body.comment.trim(),
            isPublic: true,
          },
        })
        .returning();

      res.status(201).json({
        id: String(saved!.id),
        rating: saved!.rating,
        comment: saved!.comment,
        createdAt: saved!.createdAt.toISOString(),
      });
    } catch (err) {
      next(err);
    }
  }
);

/**
 * Route `GET /api/v1/me/dashboard` — Tổng hợp toàn bộ dữ liệu Bảng điều khiển Học viên (`StudentDashboardView`).
 * - **Mục tiêu:** Trả về buổi đang phát Live, buổi nên học tiếp (`resumeSession`), bài tập/kỳ thi sắp tới,
 *   biểu đồ năng lực kỹ năng (`skillMastery`), xu hướng điểm thi (`attemptTrend`) và 10 thông báo mới nhất.
 * - **Liên kết luồng:** Frontend gọi từ `learningApi.getStudentDashboard()` / `getDashboardSummary()`.
 *   Đọc `enrollments`, `cohorts`, `class_sessions`, `session_progress`, `assessments`, `assessment_attempts`, `student_skill_states`, `skills`, `notifications`.
 */
// 3.1 GET /me/dashboard
learningRouter.get('/me/dashboard', requireAuth, async (req, res, next) => {
  try {
    const accountId = req.user!.id;
    await ensureEnrollmentsForPaidOrders(accountId);

    const [myEnrollments, getStaffForInstructor] = await Promise.all([
      db
        .select()
        .from(enrollments)
        .where(
          and(
            eq(enrollments.accountId, accountId),
            inArray(enrollments.status, ['ACTIVE', 'COMPLETED'])
          )
        ),
      buildInstructorStaffMap(),
    ]);

    const cohortIds = myEnrollments.map((e) => e.cohortId);

    const [enrolledCohorts, enrolledSessions, progressRows, allAss, myAttempts, skillStates, userNotifs] =
      await Promise.all([
        cohortIds.length > 0
          ? db.select().from(cohorts).where(inArray(cohorts.id, cohortIds))
          : Promise.resolve([]),
        cohortIds.length > 0
          ? db
              .select()
              .from(classSessions)
              .where(inArray(classSessions.cohortId, cohortIds))
              .orderBy(asc(classSessions.sessionOrder))
          : Promise.resolve([]),
        db
          .select()
          .from(sessionProgress)
          .where(eq(sessionProgress.accountId, accountId))
          .orderBy(desc(sessionProgress.lastActivityAt)),
        cohortIds.length > 0
          ? db
              .select()
              .from(assessments)
              .where(
                and(inArray(assessments.cohortId, cohortIds), eq(assessments.status, 'PUBLISHED'))
              )
          : Promise.resolve([]),
        db
          .select()
          .from(assessmentAttempts)
          .where(eq(assessmentAttempts.accountId, accountId))
          .orderBy(desc(assessmentAttempts.submittedAt)),
        db
          .select({
            skillId: studentSkillStates.skillId,
            code: skills.code,
            name: skills.name,
            masteryScore: studentSkillStates.masteryScore,
            evidenceCount: studentSkillStates.evidenceCount,
            trend: studentSkillStates.trend,
            updatedAt: studentSkillStates.updatedAt,
          })
          .from(studentSkillStates)
          .innerJoin(skills, eq(studentSkillStates.skillId, skills.id))
          .where(eq(studentSkillStates.accountId, accountId)),
        db
          .select()
          .from(notifications)
          .where(eq(notifications.recipientId, accountId))
          .orderBy(desc(notifications.createdAt))
          .limit(10),
      ]);

    const cohortMap = new Map(enrolledCohorts.map((c) => [c.id, c]));
    const progressMap = new Map(progressRows.map((p) => [p.sessionId, p]));

    const mappedSessions = enrolledSessions.map((s) => {
      const cohort = cohortMap.get(s.cohortId);
      const staffInfo = cohort ? getStaffForInstructor(cohort.instructorId) : undefined;
      const prog = progressMap.get(s.id);
      const sessQuiz = allAss.find((a) => a.sessionId === s.id);
      const bestAttempt = sessQuiz
        ? myAttempts.find((att) => att.assessmentId === sessQuiz.id)
        : undefined;
      const isCompleted = Boolean(prog?.isCompleted || bestAttempt?.isPassed);
      const quizScore = bestAttempt?.scorePct
        ? Math.round(Number(bestAttempt.scorePct))
        : isCompleted
          ? 100
          : null;

      return mapClassSessionDto(s, {
        hostInstructorName: staffInfo?.instructorName,
        isCompleted,
        lastPositionSec: prog?.lastPositionSec ?? 0,
        maxWatchedSec: prog?.maxWatchedSec ?? prog?.lastPositionSec ?? 0,
        assessmentId: sessQuiz ? String(sessQuiz.id) : undefined,
        quizScore,
      });
    });

    const liveSession =
      mappedSessions.find((s) => s.status === 'LIVE') || null;

    const replayReadySessions = mappedSessions.filter((s) => s.status === 'REPLAY_READY');
    const resumeSession =
      replayReadySessions.find((s) => !s.isCompleted && s.lastPositionSec > 0) ||
      replayReadySessions.find((s) => !s.isCompleted) ||
      replayReadySessions[0] ||
      null;

    const policy = await getAcademicCompletionPolicy();
    const sessionStatusById = new Map(
      mappedSessions.map((s) => [String(s.id), s.status])
    );
    const activeAssessments = allAss.filter((a) => {
      if (a.sessionId) {
        return sessionStatusById.get(String(a.sessionId)) === 'REPLAY_READY';
      }
      const cohortSess = mappedSessions.filter(
        (s) => String(s.cohortId) === String(a.cohortId)
      );
      const reqCount = computeRequiredSessionsCount(
        cohortSess.length,
        policy.requiredSessionCompletionPct
      );
      const doneCount = cohortSess.filter((s) => s.isCompleted).length;
      return cohortSess.length > 0 && doneCount >= reqCount;
    });

    const upcomingTasks = activeAssessments.map((a) => {
      const cohort = cohortMap.get(a.cohortId);
      const bestAttempt = myAttempts.find((att) => att.assessmentId === a.id);
      const scoreNum =
        bestAttempt?.scorePct != null ? Math.round(Number(bestAttempt.scorePct)) : null;
      const isPassed = Boolean(bestAttempt?.isPassed);
      const scoreSuffix = scoreNum != null ? ` (${scoreNum}%)` : '';

      return {
        id: String(a.id),
        sessionId: a.sessionId ? String(a.sessionId) : String(replayReadySessions[0]?.id || mappedSessions[0]?.id || ''),
        cohortId: String(a.cohortId),
        cohortCode: cohort?.code || '',
        title: a.title,
        type: (a.purpose === 'FINAL_EXAM' ? 'PROJECT_MILESTONE' : 'SESSION_ASSIGNMENT') as
          | 'SESSION_ASSIGNMENT'
          | 'PROJECT_MILESTONE',
        dueText: a.dueAt ? a.dueAt.toLocaleDateString('vi-VN') : 'Tuần này',
        urgency: (isPassed ? 'SAFE' : bestAttempt ? 'WARNING' : 'URGENT') as
          | 'SAFE'
          | 'WARNING'
          | 'URGENT',
        score: scoreNum,
        statusLabel: isPassed
          ? `Đã đạt${scoreSuffix}`
          : bestAttempt
            ? `Cần làm lại${scoreSuffix}`
            : 'Chưa làm bài',
      };
    });

    // Dynamic attemptTrend from student's actual assessment attempts
    const chronologicalAttempts = [...myAttempts].reverse();
    const attemptTrend = chronologicalAttempts.map((att, idx) => {
      const ass = allAss.find((a) => a.id === att.assessmentId);
      const sess = ass?.sessionId
        ? enrolledSessions.find((s) => s.id === ass.sessionId)
        : undefined;
      const val = Math.round(Number(att.scorePct || 0));
      return {
        label: sess ? `Buổi ${sess.sessionOrder}` : `Lượt ${idx + 1}`,
        subLabel: sess?.title || ass?.title || '',
        value: val,
        detailText: `${val}/100 điểm · ${att.isPassed ? 'Đạt chuẩn' : 'Cần ôn tập thêm'}`,
      };
    });

    const completedSessionsCount = progressRows.filter((p) => p.isCompleted).length;

    res.json({
      liveSession,
      resumeSession,
      sessions: mappedSessions,
      upcomingTasks,
      streakDays: completedSessionsCount,
      skillMastery: skillStates.map((s) => {
        const score = normalizeMasteryScore(s.masteryScore);
        const rawTrend = Number(s.trend || 0);
        const pctDelta = Math.abs(rawTrend) <= 1 && rawTrend !== 0
          ? Math.round(rawTrend * 100)
          : Math.round(rawTrend);
        return {
          skillId: String(s.skillId),
          code: s.code,
          skillName: s.name,
          score,
          masteryScore: score,
          evidenceCount: s.evidenceCount,
          trend: pctDelta > 0 ? `+${pctDelta}%` : pctDelta < 0 ? `${pctDelta}%` : 'Ổn định',
          lastUpdated: s.updatedAt.toLocaleDateString('vi-VN'),
        };
      }),
      attemptTrend,
      notifications: userNotifs.map((n) => {
        const meta = (n.metadata || {}) as {
          cohortId?: number | string;
          cohortCode?: string;
          actionUrl?: string;
          reasonBadge?: string;
        };
        return {
          id: String(n.id),
          type: n.type,
          title: n.title,
          body: n.body,
          message: n.body,
          cohortId: meta.cohortId ? String(meta.cohortId) : undefined,
          cohortCode: meta.cohortCode,
          actionUrl: meta.actionUrl,
          reasonBadge: meta.reasonBadge,
          isRead: n.isRead,
          readAt: n.readAt ? n.readAt.toISOString() : undefined,
          actedAt: n.actedAt ? n.actedAt.toISOString() : undefined,
          createdAt: n.createdAt.toISOString(),
        };
      }),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * Route `GET /api/v1/me/enrollments` — Danh sách các đợt học học viên đang theo học / đã hoàn thành kèm % tiến độ.
 * - **Liên kết luồng:** Frontend gọi từ `learningApi.getMyEnrollments()`. Đọc `enrollments`, `cohorts`, `courses`, `class_sessions`, `session_progress`, `orders`.
 */
// 3.2 GET /me/enrollments
learningRouter.get('/me/enrollments', requireAuth, async (req, res, next) => {
  try {
    const accountId = req.user!.id;
    const paidOrders = await ensureEnrollmentsForPaidOrders(accountId);

    const [rows, getStaffForInstructor] = await Promise.all([
      db
        .select({
          enrollmentId: enrollments.id,
          status: enrollments.status,
          finalExamPassed: enrollments.finalExamPassed,
          dropoutRiskScore: enrollments.dropoutRiskScore,
          riskLevel: enrollments.riskLevel,
          enrolledAt: enrollments.enrolledAt,
          cohort: cohorts,
          course: courses,
        })
        .from(enrollments)
        .innerJoin(cohorts, eq(enrollments.cohortId, cohorts.id))
        .innerJoin(courses, eq(cohorts.courseId, courses.id))
        .where(
          and(
            eq(enrollments.accountId, accountId),
            inArray(enrollments.status, ['ACTIVE', 'COMPLETED'])
          )
        ),
      buildInstructorStaffMap(),
    ]);

    const enrichedEnrollments = await Promise.all(
      rows.map(async (r) => {
        const allSessions = await db
          .select()
          .from(classSessions)
          .where(eq(classSessions.cohortId, r.cohort.id));

        const completedRows = await db
          .select()
          .from(sessionProgress)
          .innerJoin(classSessions, eq(sessionProgress.sessionId, classSessions.id))
          .where(
            and(
              eq(sessionProgress.accountId, accountId),
              eq(classSessions.cohortId, r.cohort.id),
              eq(sessionProgress.isCompleted, true)
            )
          );

        const totalSessionsCount = allSessions.length || 1;
        const completedSessionsCount = completedRows.length;
        const progressPercent = Math.round((completedSessionsCount / totalSessionsCount) * 100);
        const staffInfo = getStaffForInstructor(r.cohort.instructorId);
        const safeSlots = Array.isArray(r.cohort.scheduleSlots) ? r.cohort.scheduleSlots : [];
        const labels = formatScheduleLabels(safeSlots);

        return {
          id: String(r.enrollmentId),
          cohortId: String(r.cohort.id),
          cohortCode: r.cohort.code,
          status: r.status,
          progressPercent,
          completedSessionsCount,
          totalSessionsCount,
          finalExamPassed: r.finalExamPassed,
          dropoutRiskScore: r.dropoutRiskScore,
          riskLevel: r.riskLevel,
          enrolledAt: r.enrolledAt,
          cohort: {
            id: String(r.cohort.id),
            courseId: String(r.course.id),
            instructorId: String(r.cohort.instructorId),
            courseSlug: r.course.slug,
            courseTitle: r.course.title,
            code: r.cohort.code,
            name: r.cohort.name,
            status: r.cohort.status,
            curriculumVersion: r.cohort.curriculumVersion,
            techStackNotes: r.cohort.techStackNotes,
            tuitionVnd: r.cohort.tuitionVnd,
            enrolledCount: r.cohort.enrolledCount,
            enrollmentOpenAt: r.cohort.enrollmentOpenAt
              ? r.cohort.enrollmentOpenAt.toISOString()
              : new Date().toISOString(),
            startDate: r.cohort.startDate,
            endDate: r.cohort.endDate,
            scheduleLabel: labels.scheduleLabel,
            timeRangeLabel: labels.timeRangeLabel,
            scheduleSlots: safeSlots,
            instructorName: staffInfo.instructorName,
            instructorHeadline: staffInfo.instructorHeadline,
            instructorAvatarUrl: staffInfo.instructorAvatarUrl,
            staff: staffInfo.staff,
          },
          course: {
            id: String(r.course.id),
            title: r.course.title,
            slug: r.course.slug,
            thumbnailUrl: r.course.thumbnailUrl,
            difficultyLevel: r.course.difficultyLevel,
          },
        };
      })
    );

    const receipts = await Promise.all(
      paidOrders.map(async (ord) => {
        const [cohort] = await db
          .select()
          .from(cohorts)
          .where(eq(cohorts.id, ord.cohortId))
          .limit(1);
        const [course] = cohort
          ? await db.select().from(courses).where(eq(courses.id, cohort.courseId)).limit(1)
          : [];
        const [tx] = await db
          .select()
          .from(paymentTransactions)
          .where(eq(paymentTransactions.orderId, ord.id))
          .limit(1);

        return {
          orderCode: ord.orderCode,
          cohortCode: cohort?.code || '',
          courseTitle: course?.title || cohort?.name || '',
          amountVnd: ord.amountVnd,
          paidAt: (ord.paidAt || ord.createdAt).toLocaleString('vi-VN'),
          bankName: env.SEPAY_BANK_NAME,
          transactionRef: tx?.gatewayTxnId || `FT-${ord.orderCode}`,
        };
      })
    );

    res.json({
      enrolledCohortIds: enrichedEnrollments.map((e) => e.cohortId),
      cohorts: enrichedEnrollments.map((e) => e.cohort),
      receipts,
      enrollments: enrichedEnrollments,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * Route `GET /api/v1/cohorts/:cohortId/workspace` — Tải không gian lớp học đầy đủ (6 buổi học, điểm Quiz, tài liệu, đề thi cuối khóa, đánh giá).
 * - **Liên kết luồng:** Frontend gọi từ `learningApi.getCohortWorkspace(cohortId)`.
 *   Đọc `cohorts`, `courses`, `enrollments`, `class_sessions`, `session_progress`, `session_attachments`, `assessments`, `assessment_attempts`, `course_reviews`.
 */
// 3.3 GET /cohorts/:cohortId/workspace
learningRouter.get('/cohorts/:cohortId/workspace', requireAuth, async (req, res, next) => {
  try {
    const cohort = await resolveCohort(req.params.cohortId);
    if (!cohort) {
      res.status(404).json({
        success: false,
        status: 404,
        code: 'COHORT_NOT_FOUND',
        message: 'Không tìm thấy lớp học',
        error: {
          code: 'COHORT_NOT_FOUND',
          message: 'Không tìm thấy lớp học',
        },
      });
      return;
    }

    const studentAccountId = req.user!.id;
    const userRole = String(req.user!.role || '').trim().toUpperCase();
    let studentEnrollment: typeof enrollments.$inferSelect | undefined;

    if (userRole === 'STUDENT') {
      await ensureEnrollmentsForPaidOrders(studentAccountId);
      const [enr] = await db
        .select()
        .from(enrollments)
        .where(
          and(
            eq(enrollments.accountId, studentAccountId),
            eq(enrollments.cohortId, cohort.id),
            inArray(enrollments.status, ['ACTIVE', 'COMPLETED'])
          )
        )
        .limit(1);

      if (!enr) {
        const message = 'Bạn chưa ghi danh hoặc chưa hoàn tất thanh toán học phí cho đợt học này';
        res.status(403).json({
          success: false,
          status: 403,
          code: 'NOT_ENROLLED_IN_COHORT',
          message,
          error: {
            code: 'NOT_ENROLLED_IN_COHORT',
            message,
          },
        });
        return;
      }
      studentEnrollment = enr;
    }

    const [
      [course],
      initialSessions,
      cohortAssessments,
      getStaffForInstructor,
      allCats,
      allSkills,
      allCourseSkills,
      progressList,
      attemptList,
    ] = await Promise.all([
      db.select().from(courses).where(eq(courses.id, cohort.courseId)).limit(1),
      db
        .select()
        .from(classSessions)
        .where(eq(classSessions.cohortId, cohort.id))
        .orderBy(asc(classSessions.sessionOrder)),
      db.select().from(assessments).where(eq(assessments.cohortId, cohort.id)),
      buildInstructorStaffMap(),
      db.select().from(categories),
      db.select().from(skills),
      db.select().from(courseSkills),
      db
        .select()
        .from(sessionProgress)
        .where(eq(sessionProgress.accountId, studentAccountId)),
      db
        .select()
        .from(assessmentAttempts)
        .where(eq(assessmentAttempts.accountId, studentAccountId))
        .orderBy(desc(assessmentAttempts.submittedAt)),
    ]);

    let sessions = initialSessions;
    if (sessions.length === 0 && course && Array.isArray(course.syllabusTemplate) && course.syllabusTemplate.length > 0) {
      const rawSlots = Array.isArray(cohort.scheduleSlots) && cohort.scheduleSlots.length > 0
        ? cohort.scheduleSlots
        : [{ dayOfWeek: 2, startTime: '19:30', endTime: '21:30' }, { dayOfWeek: 4, startTime: '19:30', endTime: '21:30' }];
      const baseStart = cohort.startDate ? new Date(`${cohort.startDate}T00:00:00Z`) : new Date('2026-05-11T00:00:00Z');
      const cursor = new Date(Number.isNaN(baseStart.getTime()) ? Date.now() : baseStart.getTime());

      const toInsert = (course.syllabusTemplate as Array<{
        sessionOrder?: number;
        order?: number;
        title?: string;
        summary?: string;
        description?: string;
        activityTags?: string[];
        durationMinutes?: number;
      }>).map((item, idx) => {
        const order = item.sessionOrder ?? item.order ?? idx + 1;
        let matchedSlot = rawSlots[idx % rawSlots.length]!;
        for (let step = 0; step < 14; step++) {
          const day = cursor.getUTCDay();
          const slot = rawSlots.find((sl) => Number(sl.dayOfWeek) === day);
          if (slot) {
            matchedSlot = slot;
            break;
          }
          cursor.setUTCDate(cursor.getUTCDate() + 1);
        }
        const [sh = 19, sm = 30] = (matchedSlot.startTime || '19:30').split(':').map(Number);
        const [eh = 21, em = 30] = (matchedSlot.endTime || '21:30').split(':').map(Number);
        const startUtc = new Date(cursor.getTime());
        startUtc.setUTCHours(Math.max(0, sh - 7), sm || 0, 0, 0);
        const endUtc = new Date(cursor.getTime());
        endUtc.setUTCHours(Math.max(0, eh - 7), em || 0, 0, 0);
        cursor.setUTCDate(cursor.getUTCDate() + 1);

        const cleanItemTitle = (item.title || `Buổi ${order}`)
          .replace(/^Buổi\s+\d+\s*(?:\([^)]*\))?\s*:\s*/i, '')
          .trim();

        return {
          cohortId: cohort.id,
          instructorId: cohort.instructorId,
          sessionOrder: order,
          title: cleanItemTitle,
          descriptionMd: item.summary || item.description || '',
          activityTags: Array.isArray(item.activityTags) ? item.activityTags : ['THEORY', 'LIVE_CODING'],
          scheduledStart: startUtc,
          scheduledEnd: endUtc,
          status: 'SCHEDULED' as const,
          livekitRoomName: `room-${cohort.code.toLowerCase()}-s0${order}`,
          videoProvider: 'R2_HLS_AES128' as const,
          videoR2Key: null,
          durationSeconds: (item.durationMinutes || 90) * 60,
          aiSummaryMd: item.summary || item.description || `Tài liệu chuẩn bị cho Buổi ${order}.`,
        };
      });

      sessions = await db.insert(classSessions).values(toInsert).returning();
    }

    const sessionIds = sessions.map((s) => s.id);
    const [attachments, allAssessmentItems, allChunks] = await Promise.all([
      sessionIds.length > 0
        ? db
            .select()
            .from(sessionAttachments)
            .where(inArray(sessionAttachments.sessionId, sessionIds))
        : Promise.resolve([]),
      cohortAssessments.length > 0
        ? db
            .select()
            .from(assessmentItems)
            .where(
              inArray(
                assessmentItems.assessmentId,
                cohortAssessments.map((a) => a.id)
              )
            )
            .orderBy(asc(assessmentItems.itemOrder))
        : Promise.resolve([]),
      sessionIds.length > 0
        ? db
            .select()
            .from(knowledgeChunks)
            .where(inArray(knowledgeChunks.sessionId, sessionIds))
            .orderBy(asc(knowledgeChunks.chunkIndex))
        : Promise.resolve([]),
    ]);

    const progressMap = new Map(progressList.map((p) => [p.sessionId, p]));
    const staffInfo = getStaffForInstructor(cohort.instructorId);
    const safeSlots = Array.isArray(cohort.scheduleSlots) ? cohort.scheduleSlots : [];
    const labels = formatScheduleLabels(safeSlots);

    const finalExam = cohortAssessments.find((a) => a.purpose === 'FINAL_EXAM');
    const finalExamAttempt = finalExam
      ? attemptList.find((att) => att.assessmentId === finalExam.id && att.isPassed)
      : undefined;

    const mappedSessions = sessions.map((s) => {
      const prog = progressMap.get(s.id);
      const sessQuiz = cohortAssessments.find(
        (a) => a.sessionId === s.id && a.purpose === 'SESSION_ASSIGNMENT'
      );
      const bestQuizAttempt = sessQuiz
        ? attemptList.find((att) => att.assessmentId === sessQuiz.id)
        : undefined;

      const isCompleted = Boolean(prog?.isCompleted || bestQuizAttempt?.isPassed);
      const quizScore = bestQuizAttempt?.scorePct
        ? Math.round(Number(bestQuizAttempt.scorePct))
        : isCompleted
          ? 100
          : null;

      const sessAttachments = attachments.filter((att) => att.sessionId === s.id);
      const quizItems = sessQuiz
        ? allAssessmentItems.filter((item) => item.assessmentId === sessQuiz.id)
        : [];
      const sessChunks = allChunks.filter((ch) => ch.sessionId === s.id);

      const canRevealAnswerKey = isCompleted || userRole !== 'STUDENT';
      const quizQuestions = quizItems.map((item) => {
        const pCfg = (item.promptConfig || {}) as { prompt?: string; question?: string; options?: string[] };
        const gCfg = (item.gradingConfig || {}) as { correctIndex?: number };
        return {
          id: String(item.id),
          question: pCfg.prompt || pCfg.question || '',
          options: Array.isArray(pCfg.options) ? pCfg.options : [],
          ...(canRevealAnswerKey
            ? {
                correctIndex: gCfg.correctIndex ?? 0,
                explanation: item.explanationMd || '',
              }
            : {}),
        };
      });

      const aiCitations = sessChunks.map((ch, idx) => {
        const sec = ch.startSec ?? idx * 15 + 10;
        return {
          timestampSec: sec,
          timestampLabel: formatSecondsToMmSs(sec),
          topic: ch.pageNumber ? `Slide Trang ${ch.pageNumber}` : `Phần ${idx + 1}`,
          snippet: ch.content,
        };
      });

      return mapClassSessionDto(s, {
        hostInstructorName: staffInfo.instructorName,
        isCompleted,
        lastPositionSec: prog?.lastPositionSec ?? 0,
        maxWatchedSec: prog?.maxWatchedSec ?? prog?.lastPositionSec ?? 0,
        attachmentsCount: sessAttachments.length,
        assessmentId: sessQuiz ? String(sessQuiz.id) : undefined,
        quizScore,
        quizQuestions,
        aiCitations,
      });
    });

    const mappedMaterials = attachments.map((att) => {
      const sess = sessions.find((s) => s.id === att.sessionId);
      const fileType = inferMaterialFileType(att.fileName, att.mimeType);
      const sizeStr = `${(att.fileSizeBytes / (1024 * 1024)).toFixed(1)} MB`;
      return {
        id: String(att.id),
        cohortId: String(cohort.id),
        sessionId: String(att.sessionId),
        sessionOrder: sess?.sessionOrder ?? 1,
        title: att.fileName,
        fileName: att.fileName,
        fileType,
        type: fileType,
        mimeType: att.mimeType,
        fileSize: sizeStr,
        sizeLabel: sizeStr,
        fileSizeBytes: att.fileSizeBytes,
        downloadUrl: buildAttachmentDownloadUrl(att.r2ObjectKey),
        updatedAt: att.createdAt.toLocaleDateString('vi-VN'),
      };
    });

    const catMap = new Map(allCats.map((c) => [c.id, c]));
    const skillMap = new Map(allSkills.map((s) => [s.id, s]));
    const syllabus = Array.isArray(course?.syllabusTemplate) ? course.syllabusTemplate : [];
    const policy = await getAcademicCompletionPolicy();
    const requiredSessionsCount = computeRequiredSessionsCount(
      mappedSessions.length,
      policy.requiredSessionCompletionPct
    );
    const completedSessionsCount = mappedSessions.filter((s) => s.isCompleted).length;
    const eligibleForFinalExam =
      mappedSessions.length > 0 && completedSessionsCount >= requiredSessionsCount;

    res.json({
      cohort: {
        id: String(cohort.id),
        courseId: String(cohort.courseId),
        instructorId: String(cohort.instructorId),
        courseSlug: course?.slug || '',
        courseTitle: course?.title || cohort.name,
        code: cohort.code,
        name: cohort.name,
        status: cohort.status,
        curriculumVersion: cohort.curriculumVersion,
        techStackNotes: cohort.techStackNotes,
        tuitionVnd: cohort.tuitionVnd,
        enrolledCount: cohort.enrolledCount,
        enrollmentOpenAt: cohort.enrollmentOpenAt
          ? cohort.enrollmentOpenAt.toISOString()
          : new Date().toISOString(),
        startDate: cohort.startDate,
        endDate: cohort.endDate,
        scheduleLabel: labels.scheduleLabel,
        timeRangeLabel: labels.timeRangeLabel,
        scheduleSlots: safeSlots,
        instructorName: staffInfo.instructorName,
        instructorHeadline: staffInfo.instructorHeadline,
        instructorAvatarUrl: staffInfo.instructorAvatarUrl,
        staff: staffInfo.staff,
      },
      course: course
        ? {
            id: String(course.id),
            slug: course.slug,
            title: course.title,
            category: catMap.get(course.categoryId)?.name || '',
            shortDescription: course.shortDescription,
            descriptionMd: course.descriptionMd,
            thumbnailUrl: course.thumbnailUrl,
            difficultyLevel: course.difficultyLevel,
            durationWeeks: syllabus.length > 0 ? Math.ceil(syllabus.length / 2) : 0,
            totalHours: syllabus.length * 3,
            ratingAvg: 0,
            reviewCount: 0,
            syllabusTemplate: syllabus,
            skills: allCourseSkills
              .filter((cs) => cs.courseId === course.id)
              .map((cs) => {
                const sk = skillMap.get(cs.skillId);
                return sk
                  ? {
                      id: String(sk.id),
                      type: cs.skillRole,
                      code: sk.code,
                      name: sk.name,
                    }
                  : null;
              })
              .filter((x): x is NonNullable<typeof x> => x !== null),
          }
        : null,
      sessions: mappedSessions,
      materials: mappedMaterials,
      assessments: cohortAssessments.map((a) => ({
        ...a,
        id: String(a.id),
        cohortId: String(a.cohortId),
        sessionId: a.sessionId ? String(a.sessionId) : null,
      })),
      finalExamId: finalExam ? String(finalExam.id) : undefined,
      finalExamPassed: Boolean(studentEnrollment?.finalExamPassed || finalExamAttempt),
      eligibleForFinalExam,
      requiredSessionsCount,
      academicPolicy: policy,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * Route `GET /api/v1/cohorts/:cohortId/sessions/:sessionId` — Tải phòng xem lại bài giảng (Replay Room): nguồn video R2/MP4,
 * phụ đề transcript có mốc giây, lịch sử chat Trợ giảng AI, danh sách tài liệu, thảo luận Q&A và trạng thái Quiz cuối buổi.
 * - **Liên kết luồng:** Frontend gọi từ `learningApi.getSessionDetail(cohortId, sessionId)`.
 *   Đọc `class_sessions`, `cohorts`, `session_progress`, `session_attachments`, `knowledge_chunks`, `assessments`, `assessment_items`, `chat_sessions`, `chat_messages`, `discussion_threads`.
 */
// 3.4 GET /cohorts/:cohortId/sessions/:sessionId
learningRouter.get(
  '/cohorts/:cohortId/sessions/:sessionId',
  requireAuth,
  async (req, res, next) => {
    try {
      const cohort = await resolveCohort(req.params.cohortId);
      const session = await resolveSession(req.params.sessionId, cohort?.id);

      if (!session) {
        res.status(404).json({
          success: false,
          status: 404,
          code: 'SESSION_NOT_FOUND',
          message: 'Không tìm thấy buổi học',
          error: {
            code: 'SESSION_NOT_FOUND',
            message: 'Không tìm thấy buổi học',
          },
        });
        return;
      }

      const studentAccountId = req.user!.id;
      const userRole = String(req.user!.role || '').trim().toUpperCase();
      if (userRole === 'STUDENT') {
        await ensureEnrollmentsForPaidOrders(studentAccountId);
        const [enr] = await db
          .select()
          .from(enrollments)
          .where(
            and(
              eq(enrollments.accountId, studentAccountId),
              eq(enrollments.cohortId, session.cohortId),
              inArray(enrollments.status, ['ACTIVE', 'COMPLETED'])
            )
          )
          .limit(1);

        if (!enr) {
          const message = 'Bạn chưa ghi danh hoặc chưa hoàn tất thanh toán học phí cho đợt học này';
          res.status(403).json({
            success: false,
            status: 403,
            code: 'NOT_ENROLLED_IN_COHORT',
            message,
            error: {
              code: 'NOT_ENROLLED_IN_COHORT',
              message,
            },
          });
          return;
        }
      }

      const [attachments, subtitleRows, [quiz], discussions, progRows, chunks, getStaffForInstructor] =
        await Promise.all([
          db
            .select()
            .from(sessionAttachments)
            .where(eq(sessionAttachments.sessionId, session.id)),
          db
            .select()
            .from(sessionSubtitles)
            .where(eq(sessionSubtitles.sessionId, session.id)),
          db
            .select()
            .from(assessments)
            .where(eq(assessments.sessionId, session.id))
            .limit(1),
          buildFormattedDiscussions(
            session.id,
            session.sessionOrder,
            session.title,
            String(session.cohortId)
          ),
          db
            .select()
            .from(sessionProgress)
            .where(
              and(
                eq(sessionProgress.accountId, studentAccountId),
                eq(sessionProgress.sessionId, session.id)
              )
            )
            .limit(1),
          db
            .select()
            .from(knowledgeChunks)
            .where(eq(knowledgeChunks.sessionId, session.id))
            .orderBy(asc(knowledgeChunks.chunkIndex)),
          buildInstructorStaffMap(),
        ]);

      const prog = progRows[0];
      const staffInfo = getStaffForInstructor(session.instructorId);

      let bestQuizAttempt: typeof assessmentAttempts.$inferSelect | undefined;
      let quizItems: Array<typeof assessmentItems.$inferSelect> = [];
      if (quiz) {
        const [attempts, items] = await Promise.all([
          db
            .select()
            .from(assessmentAttempts)
            .where(
              and(
                eq(assessmentAttempts.assessmentId, quiz.id),
                eq(assessmentAttempts.accountId, studentAccountId)
              )
            )
            .orderBy(desc(assessmentAttempts.scorePct)),
          db
            .select()
            .from(assessmentItems)
            .where(eq(assessmentItems.assessmentId, quiz.id))
            .orderBy(asc(assessmentItems.itemOrder)),
        ]);
        bestQuizAttempt = attempts[0];
        quizItems = items;
      }

      const isCompleted = Boolean(prog?.isCompleted || bestQuizAttempt?.isPassed);
      const quizScore = bestQuizAttempt?.scorePct
        ? Math.round(Number(bestQuizAttempt.scorePct))
        : isCompleted
          ? 100
          : null;

      const canRevealAnswerKey = isCompleted || userRole !== 'STUDENT';
      const quizQuestions = quizItems.map((item) => {
        const pCfg = (item.promptConfig || {}) as { prompt?: string; question?: string; options?: string[] };
        const gCfg = (item.gradingConfig || {}) as { correctIndex?: number };
        return {
          id: String(item.id),
          question: pCfg.prompt || pCfg.question || '',
          options: Array.isArray(pCfg.options) ? pCfg.options : [],
          ...(canRevealAnswerKey
            ? {
                correctIndex: gCfg.correctIndex ?? 0,
                explanation: item.explanationMd || '',
              }
            : {}),
        };
      });

      // Tách rõ nguồn Video (`VIDEO_TRANSCRIPT`), Mục lục Chương (`VIDEO_CHAPTER`) và Tài liệu PDF (`ATTACHMENT_DOC`)
      const attachmentNameById = new Map<number, string>(
        attachments.map((a) => [a.id, a.fileName])
      );
      const chapterMarkerChunks = chunks.filter(
        (ch) =>
          ch.sourceType === 'VIDEO_CHAPTER' ||
          (ch.sourceType === 'VIDEO_TRANSCRIPT' && ch.content.trim().startsWith('[Chương bài giảng]'))
      );
      const fineVideoChunks = chunks.filter(
        (ch) =>
          ch.sourceType === 'VIDEO_TRANSCRIPT' && !ch.content.trim().startsWith('[Chương bài giảng]')
      );

      const aiCitations = chunks.map((ch, idx) => {
        const isDoc = ch.sourceType === 'ATTACHMENT_DOC';
        const isChapter =
          ch.sourceType === 'VIDEO_CHAPTER' || ch.content.trim().startsWith('[Chương bài giảng]');
        const sec = isDoc ? 0 : (ch.startSec ?? idx * 15 + 10);
        const endSec = !isDoc && ch.endSec != null && ch.endSec > sec ? ch.endSec : sec;
        const attName = ch.attachmentId != null ? attachmentNameById.get(ch.attachmentId) : undefined;
        return {
          timestampSec: sec,
          timestampLabel: isDoc
            ? ch.pageNumber && ch.pageNumber > 0
              ? `${attName || 'Tài liệu PDF'} · Trang ${ch.pageNumber}`
              : attName || 'Tài liệu buổi học'
            : endSec > sec
              ? `${formatSecondsToMmSs(sec)} – ${formatSecondsToMmSs(endSec)}`
              : formatSecondsToMmSs(sec),
          topic: isDoc
            ? ch.pageNumber && ch.pageNumber > 0
              ? `${attName || 'Tài liệu PDF'} · Trang ${ch.pageNumber}`
              : attName || 'Tài liệu buổi học'
            : isChapter
              ? 'Mục lục phần bài giảng'
              : ch.pageNumber && ch.pageNumber > 0
                ? `Slide Trang ${ch.pageNumber}`
                : `Đoạn ${idx + 1}`,
          snippet: ch.content,
        };
      });

      // Ưu tiên phụ đề câu ngắn từ WebVTT (`session_subtitles.vtt_content`), nếu buổi học cũ chưa có VTT thì tách câu IT-safe và chia tỷ lệ thời gian theo độ dài ký tự
      const viSubtitleRow =
        subtitleRows.find((s) => s.languageCode === 'vi' && Boolean(s.vttContent?.trim())) ||
        subtitleRows.find((s) => Boolean(s.vttContent?.trim()));
      const parsedVttBlocks = viSubtitleRow?.vttContent
        ? parseWebVttCues(viSubtitleRow.vttContent)
        : [];

      const rawSubtitleBlocks =
        parsedVttBlocks.length > 0
          ? parsedVttBlocks
          : fineVideoChunks.map((ch, idx) => ({
              id: ch.id,
              startSec: ch.startSec ?? idx * 30,
              endSec: ch.endSec ?? (ch.startSec ?? idx * 30) + 30,
              text: ch.content,
              pageNumber: ch.pageNumber && ch.pageNumber > 0 ? ch.pageNumber : null,
            }));

      const generatedCues = splitTranscriptIntoSubtitleCues(rawSubtitleBlocks, {
        maxCharsPerCue: 105,
        defaultBlockSpanSec: 30,
      });

      const transcript = generatedCues.map((cue, idx) => ({
        id: cue.id,
        sec: cue.sec,
        startSec: cue.startSec,
        endSec: cue.endSec,
        timeLabel: cue.timeLabel,
        rangeLabel: cue.rangeLabel,
        speaker: staffInfo.instructorName,
        text: cue.text,
        slidePage: cue.slidePage,
        slideLabel: cue.slidePage ? `Tài liệu Trang ${cue.slidePage}` : `Câu ${idx + 1}`,
      }));

      const chapterSource =
        chapterMarkerChunks.length > 0
          ? chapterMarkerChunks
          : fineVideoChunks.filter(
              (_, idx) =>
                fineVideoChunks.length <= 6 ||
                idx % Math.ceil(fineVideoChunks.length / 6) === 0
            );

      const chapters = chapterSource.map((ch, idx) => {
        const sec = ch.startSec ?? idx * 60;
        const rawTitle = ch.content.replace(/^\[Chương bài giảng\]\s*/i, '').trim();
        const prefixedChapterMatch = rawTitle.match(/^(Phần\s+\d+\s*:\s*[^:\n]{2,95}):/i);
        const colonPos = rawTitle.indexOf(':');
        const cleanTitle = prefixedChapterMatch
          ? prefixedChapterMatch[1]!.trim()
          : colonPos > 0 && colonPos < 80
            ? rawTitle.slice(0, colonPos).trim()
            : `Phần ${idx + 1}: ${rawTitle.slice(0, 68)}`;
        const endSec = ch.endSec && ch.endSec > sec ? ch.endSec : sec + 60;
        return {
          id: `chap-${ch.id}`,
          sec,
          startSec: sec,
          endSec,
          timeLabel: formatSecondsToMmSs(sec),
          title: cleanTitle,
          slideRange:
            ch.pageNumber && ch.pageNumber > 0
              ? `Trang ${ch.pageNumber}`
              : `${formatSecondsToMmSs(sec)} – ${formatSecondsToMmSs(endSec)}`,
          slideLabel:
            ch.pageNumber && ch.pageNumber > 0
              ? `Trang ${ch.pageNumber}`
              : `Phần ${idx + 1}`,
        };
      });

      const tutorSessions = await db
        .select()
        .from(chatSessions)
        .where(
          and(
            eq(chatSessions.accountId, studentAccountId),
            eq(chatSessions.sessionId, session.id),
            eq(chatSessions.scope, 'SESSION_TUTOR')
          )
        )
        .orderBy(desc(chatSessions.createdAt));

      let aiChatHistory: Array<{
        id: string;
        role: 'AI' | 'USER';
        content: string;
        citations?: Array<{ label: string; jumpSec?: number; slideLabel: string }>;
        createdAt: string;
      }> = [];

      if (tutorSessions[0]) {
        const msgs = await db
          .select()
          .from(chatMessages)
          .where(eq(chatMessages.chatSessionId, tutorSessions[0].id))
          .orderBy(asc(chatMessages.createdAt));

        aiChatHistory = msgs.map((m) => ({
          id: String(m.id),
          role: m.role === 'assistant' ? 'AI' : 'USER',
          content: m.content,
          citations: Array.isArray(m.citations)
            ? (m.citations as Array<{ label: string; jumpSec?: number; slideLabel: string }>)
            : [],
          createdAt: m.createdAt.toISOString(),
        }));
      }

      const videoSource =
        session.status === 'SCHEDULED'
          ? { videoUrl: '', playbackType: 'NONE' as const, storageKey: '' }
          : resolvePlayableVideoSource(session.videoR2Key, session.sessionOrder);

      res.json({
        session: mapClassSessionDto(session, {
          hostInstructorName: staffInfo.instructorName,
          isCompleted,
          lastPositionSec: prog?.lastPositionSec ?? 0,
          maxWatchedSec: prog?.maxWatchedSec ?? prog?.lastPositionSec ?? 0,
          attachmentsCount: attachments.length,
          assessmentId: quiz ? String(quiz.id) : undefined,
          quizScore,
          quizQuestions,
          aiCitations,
        }),
        videoUrl: videoSource.videoUrl,
        playbackType: videoSource.playbackType,
        storageKey: videoSource.storageKey,
        transcript,
        chapters,
        aiChatHistory,
        attachments: attachments.map((att) => {
          const fileType = inferMaterialFileType(att.fileName, att.mimeType);
          const sizeStr = `${(att.fileSizeBytes / (1024 * 1024)).toFixed(1)} MB`;
          return {
            id: String(att.id),
            cohortId: String(session.cohortId),
            sessionId: String(session.id),
            sessionOrder: session.sessionOrder,
            title: att.fileName,
            fileName: att.fileName,
            fileType,
            type: fileType,
            mimeType: att.mimeType,
            fileSize: sizeStr,
            sizeLabel: sizeStr,
            fileSizeBytes: att.fileSizeBytes,
            downloadUrl: buildAttachmentDownloadUrl(att.r2ObjectKey),
            updatedAt: att.createdAt.toLocaleDateString('vi-VN'),
          };
        }),
        quizSummary: quiz
          ? {
              id: String(quiz.id),
              assessmentId: String(quiz.id),
              title: quiz.title,
              questionCount: quizItems.length,
              passScorePct: quiz.passScorePct,
              passingScoreOutOf10: Number((quiz.passScorePct / 10).toFixed(1)),
              durationMinutes: quiz.durationMinutes,
              status: quiz.status,
              bestScorePercent: quizScore,
              bestScorePct: quizScore,
              isCompleted,
              isPassed: isCompleted,
            }
          : null,
        discussions,
      });
    } catch (err) {
      next(err);
    }
  }
);

/**
 * Route `PUT /api/v1/sessions/:sessionId/progress` — Lưu vị trí xem video (`lastPositionSec`, `maxWatchedSec`) và đồng bộ thời lượng thật.
 *
 * - **Mục tiêu:** Giúp học viên xem tiếp đúng giây đang dở khi quay lại (`resumeSession`), đồng thời tự cập nhật
 *   `class_sessions.duration_seconds` theo metadata thật của video HTML5 để tính % tiến độ chính xác.
 * - **Liên kết luồng (Cross-layer):**
 *   + Frontend gọi từ: `learningApi.saveSessionProgress(sessionId, ...)` (`apps/web/src/services/learning.api.ts`).
 *   + Đọc/Ghi DB: `class_sessions`, `session_progress`.
 */
// 3.5 PUT /sessions/:sessionId/progress
const progressSchema = z.object({
  lastPositionSec: z.number().int().min(0),
  durationSeconds: z.number().int().positive().optional(),
  completed: z.boolean().optional(),
});

learningRouter.put(
  '/sessions/:sessionId/progress',
  requireAuth,
  validate(progressSchema),
  async (req, res, next) => {
    try {
      const session = await resolveSession(req.params.sessionId);
      if (!session) {
        res.status(404).json({ code: 'SESSION_NOT_FOUND', message: 'Không tìm thấy buổi học' });
        return;
      }

      const allowed = await assertSessionCohortAccess({
        cohortId: session.cohortId,
        userId: req.user!.id,
        userRole: req.user!.role,
      });
      if (!allowed) {
        res.status(403).json({
          code: 'NOT_ENROLLED_IN_COHORT',
          message: 'Bạn chưa ghi danh vào đợt học của buổi này.',
        });
        return;
      }

      const sessionId = session.id;
      const accountId = req.user!.id;
      const { lastPositionSec, durationSeconds, completed } = req.body;

      // Auto-sync real HTML5 <video> metadata duration back into class_sessions.duration_seconds
      // so short or variable-length videos (e.g. 10s, 90s, 3600s) compute exact watch % instead of 0%!
      if (
        typeof durationSeconds === 'number' &&
        durationSeconds > 0 &&
        Math.abs((session.durationSeconds || 0) - durationSeconds) >= 2
      ) {
        await db
          .update(classSessions)
          .set({ durationSeconds, updatedAt: new Date() })
          .where(eq(classSessions.id, sessionId));
        session.durationSeconds = durationSeconds;
      }

      const [existingProg] = await db
        .select()
        .from(sessionProgress)
        .where(
          and(
            eq(sessionProgress.accountId, accountId),
            eq(sessionProgress.sessionId, sessionId)
          )
        )
        .limit(1);

      const isCompleted = Boolean(existingProg?.isCompleted || completed);
      const maxWatchedSec = Math.max(existingProg?.maxWatchedSec ?? 0, lastPositionSec);
      const now = new Date();
      const completedAt = existingProg?.completedAt ?? (completed ? now : null);

      await db
        .insert(sessionProgress)
        .values({
          accountId,
          sessionId,
          lastPositionSec,
          maxWatchedSec,
          isCompleted,
          completedAt,
          lastActivityAt: now,
        })
        .onConflictDoUpdate({
          target: [sessionProgress.accountId, sessionProgress.sessionId],
          set: {
            lastPositionSec,
            maxWatchedSec,
            isCompleted,
            completedAt,
            lastActivityAt: now,
          },
        });

      // Ghi nhận hành vi xem video (điều tiết 60s/lần/buổi), tự động quy đổi hiệu quả nhắc học 48h & cập nhật rủi ro bỏ học
      const trackKey = `${accountId}:${sessionId}`;
      const prevLoggedAt = lastVideoProgressTrackMap.get(trackKey) ?? 0;
      if (now.getTime() - prevLoggedAt >= 60_000 || Boolean(completed)) {
        lastVideoProgressTrackMap.set(trackKey, now.getTime());
        void recordLearnerInteraction({
          accountId,
          interactionType: 'VIDEO_WATCH_PROGRESS',
          cohortId: session.cohortId,
          sessionId,
          weight: isCompleted ? 1.8 : 1.0,
          metadata: {
            lastPositionSec,
            maxWatchedSec,
            durationSeconds: session.durationSeconds,
            isCompleted,
          },
        }).catch(() => undefined);

        if (lastPositionSec >= 15 || isCompleted) {
          void attributeReminderActedForStudent({
            accountId,
            cohortId: session.cohortId,
            sessionId,
            triggerSource: 'VIDEO_RESUME_48H',
          }).catch(() => undefined);
        }

        void recomputeAndPersistCohortEnrollmentRisk({
          accountId,
          cohortId: session.cohortId,
          correlationId: req.correlationId,
        }).catch(() => undefined);
      }

      res.json({
        sessionId: String(sessionId),
        lastPositionSec,
        maxWatchedSec,
        durationSeconds: session.durationSeconds,
        isCompleted,
        savedAt: now.toISOString(),
        updatedSession: mapClassSessionDto(session, {
          isCompleted,
          lastPositionSec,
          maxWatchedSec,
        }),
      });
    } catch (err) {
      next(err);
    }
  }
);

/**
 * Route `POST /api/v1/sessions/:sessionId/quiz-submit` — Nộp bài Quiz củng cố cuối buổi ngay trong giao diện phòng học.
 *
 * - **Mục tiêu:** Ủy quyền toàn bộ việc chấm điểm, cập nhật Elo-IRT 2PL và đánh dấu hoàn thành buổi (`>= 70%`)
 *   cho hàm thống nhất `gradeAndRecordAssessmentSubmission()` (`apps/api/src/modules/assessment/assessment.routes.ts`).
 * - **Liên kết luồng (Cross-layer):**
 *   + Frontend gọi từ: `learningApi.submitSessionQuiz(sessionId, answers)` (`apps/web/src/services/learning.api.ts`).
 *   + Đọc/Ghi DB: Thông qua `gradeAndRecordAssessmentSubmission()`.
 */
// 3.6 POST /sessions/:sessionId/quiz-submit — Unified with gradeAndRecordAssessmentSubmission!
const quickQuizSubmitSchema = z.object({
  answers: z.array(z.number().int()),
});

learningRouter.post(
  '/sessions/:sessionId/quiz-submit',
  requireAuth,
  validate(quickQuizSubmitSchema),
  async (req, res, next) => {
    try {
      const session = await resolveSession(req.params.sessionId);
      if (!session) {
        res.status(404).json({
          success: false,
          status: 404,
          code: 'SESSION_NOT_FOUND',
          message: 'Không tìm thấy buổi học',
          error: {
            code: 'SESSION_NOT_FOUND',
            message: 'Không tìm thấy buổi học',
          },
        });
        return;
      }

      const [quiz] = await db
        .select()
        .from(assessments)
        .where(eq(assessments.sessionId, session.id))
        .limit(1);

      if (!quiz) {
        res.status(404).json({
          success: false,
          status: 404,
          code: 'ASSESSMENT_NOT_FOUND',
          message: 'Buổi học này chưa có đề kiểm tra năng lực.',
        });
        return;
      }

      const graded = await gradeAndRecordAssessmentSubmission({
        assessment: quiz,
        accountId: req.user!.id,
        userRole: req.user!.role,
        rawAnswers: req.body.answers,
      });

      const policy = await getAcademicCompletionPolicy();
      const passThreshold = quiz.passScorePct ?? policy.sessionQuizPassPct;
      const passed = graded.isPassed;
      const scorePercent = graded.scorePercent;
      const correctCount = graded.correctCount;
      const totalQuestions = graded.totalQuestions;

      res.json({
        ...graded,
        scorePercent,
        correctCount,
        totalQuestions,
        passed,
        newQuizStatus: passed ? 'PASSED' : 'PENDING',
        sessionCompleted: passed,
        feedbackMessage: passed
          ? `Chúc mừng! Bạn đạt ${scorePercent}% (${correctCount}/${totalQuestions} câu đúng) và đã hoàn thành Buổi ${session.sessionOrder}.`
          : `Bạn đạt ${scorePercent}% (${correctCount}/${totalQuestions} câu đúng). Cần tối thiểu ${passThreshold}% để hoàn thành buổi học.`,
        updatedSession: mapClassSessionDto(session, {
          isCompleted: passed,
          quizScore: scorePercent,
        }),
      });
    } catch (err) {
      next(err);
    }
  }
);

/**
 * Route `POST /api/v1/ai/tutor/ask` — Hỏi **Trợ giảng AI riêng của khóa học** gắn mốc giây video đang xem.
 *
 * - **Mục tiêu:** Xác thực quyền ghi danh, chặn câu hỏi ngoài ngành/hỏi chéo môn khác, chạy Hybrid Search RRF
 *   trên học liệu độc quyền (`ENROLLED_ONLY`), sinh lời giải thích có trích dẫn mốc giây + trang Slide,
 *   và lưu lịch sử hội thoại vào `chat_sessions` / `chat_messages (scope = 'SESSION_TUTOR')`.
 * - **Liên kết luồng (Cross-layer):**
 *   + Frontend gọi từ: `learningApi.askSessionTutor()` (`apps/web/src/services/learning.api.ts`).
 *   + Tầng AI/RAG: Gọi `askCourseTutorRag()` (`apps/api/src/integrations/ragAi.service.ts` — Gemini đa model
 *     fallback -> Deterministic Course RAG; cùng hợp đồng với `aiServiceClient.askSessionTutor` -> `apps/ai-service/src/api/routes/rag_chat.py`).
 *   + Đọc/Ghi DB: `class_sessions`, `cohorts`, `courses`, `enrollments`, `knowledge_chunks`, `chat_sessions`, `chat_messages`.
 */
// 3.7 POST /ai/tutor/ask
const tutorAskSchema = z.object({
  cohortId: z.union([z.number(), z.string()]).optional(),
  sessionId: z.union([z.number(), z.string()]),
  question: z.string().min(2),
  currentVideoSec: z.number().int().min(0).optional(),
  currentTimestampSec: z.number().int().min(0).optional(),
  chatHistory: z
    .array(
      z.object({
        role: z.string(),
        content: z.string(),
      })
    )
    .max(8)
    .optional(),
});

learningRouter.post(
  '/ai/tutor/ask',
  requireAuth,
  validate(tutorAskSchema),
  async (req, res, next) => {
    try {
      const {
        cohortId: rawCohortId,
        sessionId: rawSessionId,
        question,
        currentVideoSec,
        currentTimestampSec,
        chatHistory: clientChatHistory,
      } = req.body;
      const accountId = req.user!.id;
      const userRole = req.user!.role;
      const videoSec = currentVideoSec ?? currentTimestampSec ?? 0;

      await ensureEnrollmentsForPaidOrders(accountId);

      const cohort = rawCohortId ? await resolveCohort(rawCohortId) : undefined;
      const session = await resolveSession(rawSessionId, cohort?.id);
      if (!session) {
        res.status(404).json({
          success: false,
          status: 404,
          code: 'SESSION_NOT_FOUND',
          message: 'Không tìm thấy buổi học',
          error: {
            code: 'SESSION_NOT_FOUND',
            message: 'Không tìm thấy buổi học',
          },
        });
        return;
      }

      const resolvedCohortId = session.cohortId;
      const resolvedSessionId = session.id;

      // Bước 1: Tải song song danh sách khóa đã mua (`Entitlements`), hồ sơ năng lực Elo-IRT và phiên chat riêng của buổi học này
      const [myEnrollRows, [sessionCohort], [learnerProf], learnerSkills, existingChatSessions] =
        await Promise.all([
          db
            .select({
              cohortId: enrollments.cohortId,
              status: enrollments.status,
              courseId: cohorts.courseId,
              courseTitle: courses.title,
            })
            .from(enrollments)
            .innerJoin(cohorts, eq(enrollments.cohortId, cohorts.id))
            .innerJoin(courses, eq(cohorts.courseId, courses.id))
            .where(eq(enrollments.accountId, accountId)),
          db.select().from(cohorts).where(eq(cohorts.id, resolvedCohortId)).limit(1),
          db
            .select({ fullName: userProfiles.fullName, careerGoal: userProfiles.careerGoal })
            .from(userProfiles)
            .where(eq(userProfiles.accountId, accountId))
            .limit(1),
          db
            .select({
              code: skills.code,
              name: skills.name,
              masteryScore: studentSkillStates.masteryScore,
            })
            .from(studentSkillStates)
            .innerJoin(skills, eq(studentSkillStates.skillId, skills.id))
            .where(eq(studentSkillStates.accountId, accountId)),
          db
            .select()
            .from(chatSessions)
            .where(
              and(
                eq(chatSessions.accountId, accountId),
                eq(chatSessions.sessionId, resolvedSessionId),
                eq(chatSessions.scope, 'SESSION_TUTOR')
              )
            )
            .orderBy(desc(chatSessions.createdAt))
            .limit(1),
        ]);

      const validEnrollments = myEnrollRows.filter(
        (e) => e.status === 'ACTIVE' || e.status === 'COMPLETED'
      );

      if (userRole !== 'ADMIN' && userRole !== 'INSTRUCTOR') {
        const hasCohortAccess = validEnrollments.some((e) => e.cohortId === resolvedCohortId);
        if (!hasCohortAccess) {
          res.status(403).json({
            success: false,
            status: 403,
            code: 'FORBIDDEN_COURSE_NOT_PURCHASED',
            message: 'Bạn chưa đăng ký đợt học này nên chưa thể sử dụng Trợ giảng AI của buổi học.',
            error: {
              code: 'FORBIDDEN_COURSE_NOT_PURCHASED',
              message: 'Bạn chưa đăng ký đợt học này nên chưa thể sử dụng Trợ giảng AI của buổi học.',
            },
          });
          return;
        }
      }

      const resolvedCourseId = sessionCohort?.courseId;
      const enrolledCourseIds = Array.from(
        new Set([
          ...(resolvedCourseId ? [resolvedCourseId] : []),
          ...validEnrollments.map((e) => e.courseId),
        ])
      );
      const enrolledCourseTitles = Array.from(new Set(validEnrollments.map((e) => e.courseTitle)));
      const structuredLearnerProfile = {
        fullName: learnerProf?.fullName || '',
        careerGoal: learnerProf?.careerGoal || '',
        enrolledCourseTitles,
        skillMastery: learnerSkills.map((sk) => ({
          code: sk.code,
          name: sk.name,
          score: normalizeMasteryScore(sk.masteryScore),
        })),
      };

      // Tải tối đa 4 tin nhắn gần nhất của ĐÚNG buổi học này từ PostgreSQL (`Sliding Window History`)
      let chatSess = existingChatSessions[0];
      let slidingHistory: Array<{ role: string; content: string }> = [];
      if (chatSess) {
        const recentDbMsgs = await db
          .select({ role: chatMessages.role, content: chatMessages.content })
          .from(chatMessages)
          .where(eq(chatMessages.chatSessionId, chatSess.id))
          .orderBy(desc(chatMessages.createdAt))
          .limit(4);
        slidingHistory = recentDbMsgs.reverse();
      } else if (Array.isArray(clientChatHistory) && clientChatHistory.length > 0) {
        slidingHistory = clientChatHistory.slice(-4);
      }

      const tutorStartMs = Date.now();
      let tutorResult: {
        answerMd: string;
        detectedTopic: string;
        epistemicMode?: string;
        citations: TutorCitationDto[];
      } | null = null;

      // Bước 2: Ưu tiên gọi Python AI Microservice (`POST /api/v1/ai/tutor/ask` — 3-Zone CRAG + Entitlements + Elo-IRT Profile)
      try {
        const aiTutor = await aiServiceClient.askSessionTutor(
          {
            cohortId: resolvedCohortId,
            sessionId: resolvedSessionId,
            courseId: resolvedCourseId,
            accountId,
            question,
            currentVideoSec: videoSec,
            enrolledCourseIds,
            learnerProfile: structuredLearnerProfile,
            chatHistory: slidingHistory,
          },
          req.correlationId
        );
        if (aiTutor && typeof aiTutor.answerMd === 'string' && aiTutor.answerMd.trim().length > 0) {
          const isExpansionOrBlocked =
            aiTutor.epistemicMode === 'RELATED_TECH_EXPANSION' ||
            aiTutor.epistemicMode === 'GUARDRAIL_BLOCKED';
          const normalizedCitations: TutorCitationDto[] = isExpansionOrBlocked
            ? []
            : buildGroundedTutorCitations(
                (aiTutor.citations ?? []).map((c) => ({
                  courseId: resolvedCourseId ?? 0,
                  sessionId: resolvedSessionId,
                  sourceType:
                    c.sourceType ||
                    (typeof (c.jumpSec ?? c.startSec) === 'number' ? 'VIDEO_TRANSCRIPT' : 'ATTACHMENT_DOC'),
                  startSec:
                    typeof (c.startSec ?? c.jumpSec) === 'number'
                      ? Math.floor((c.startSec ?? c.jumpSec)!)
                      : null,
                  endSec:
                    typeof c.endSec === 'number'
                      ? Math.floor(c.endSec)
                      : typeof (c.startSec ?? c.jumpSec) === 'number'
                        ? Math.floor((c.startSec ?? c.jumpSec)!)
                        : null,
                  pageNumber: typeof c.pageNumber === 'number' && c.pageNumber > 0 ? c.pageNumber : null,
                  pageNumbers: Array.isArray(c.pageNumbers) ? c.pageNumbers : undefined,
                  attachmentId: typeof c.attachmentId === 'number' ? c.attachmentId : null,
                  attachmentFileName: c.attachmentFileName ?? null,
                  content: c.snippet ?? null,
                })),
                resolvedCourseId ?? 0,
                resolvedSessionId
              );
          tutorResult = {
            answerMd: aiTutor.answerMd,
            detectedTopic: aiTutor.detectedTopic || session.title,
            epistemicMode: aiTutor.epistemicMode,
            citations: normalizedCitations,
          };
        }
      } catch {
        // AI Service tạm ngắt hoặc timeout -> tự động hạ cấp mượt sang RAG nội bộ Node.js
      }

      // Bước 3 (Fallback): Chạy Hybrid RAG 3-Zone + Entitlements nội bộ tại `ragAi.service.ts`
      if (!tutorResult) {
        try {
          tutorResult = await askCourseTutorRag({
            accountId,
            userRole,
            cohortId: resolvedCohortId,
            sessionId: resolvedSessionId,
            question,
            currentVideoSec: videoSec,
            enrolledCourseIds,
            learnerProfile: structuredLearnerProfile,
            chatHistory: slidingHistory,
          });
        } catch (err: any) {
          if (err?.statusCode === 403) {
            res.status(403).json({
              success: false,
              status: 403,
              code: err.code || 'FORBIDDEN_COURSE_NOT_PURCHASED',
              message: err.message,
              error: {
                code: err.code || 'FORBIDDEN_COURSE_NOT_PURCHASED',
                message: err.message,
              },
            });
            return;
          }
          throw err;
        }
      }

      const { answerMd, citations } = tutorResult;
      const detectedTopic = inferTechnicalTopicVi(question, tutorResult.detectedTopic || session.title);

      if (!chatSess) {
        const [created] = await db
          .insert(chatSessions)
          .values({
            accountId,
            scope: 'SESSION_TUTOR',
            cohortId: resolvedCohortId,
            sessionId: resolvedSessionId,
            title: `Hỏi đáp Trợ giảng AI — Buổi ${session.sessionOrder}`,
          })
          .returning();
        chatSess = created;
      }

      if (chatSess) {
        const measuredLatencyMs = Math.max(1, Date.now() - tutorStartMs);
        const estPromptTokens = Math.max(24, Math.ceil(question.length / 3.5) + 180);
        const estCompletionTokens = Math.max(20, Math.ceil(answerMd.length / 3.5));
        await db.insert(chatMessages).values([
          {
            chatSessionId: chatSess.id,
            role: 'user',
            content: question,
            detectedTopic,
          },
          {
            chatSessionId: chatSess.id,
            role: 'assistant',
            content: answerMd,
            detectedTopic,
            citations,
            llmProvider: 'gemini',
            llmModel: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
            promptTokens: estPromptTokens,
            completionTokens: estCompletionTokens,
            latencyMs: measuredLatencyMs,
          },
        ]);
      }

      void recordLearnerInteraction({
        accountId,
        interactionType: 'TUTOR_QUESTION',
        courseIdOrSlug: resolvedCourseId ?? undefined,
        cohortId: resolvedCohortId,
        sessionId: resolvedSessionId,
        queryText: question.slice(0, 300),
        weight: 1.6,
        metadata: {
          detectedTopic,
          currentVideoSec: videoSec,
        },
      }).catch(() => undefined);

      res.json({
        answerMd,
        detectedTopic,
        epistemicMode: tutorResult.epistemicMode,
        citations,
      });
    } catch (err) {
      next(err);
    }
  }
);

/**
 * Routes `GET/POST /api/v1/sessions/:sessionId/discussions` — Lấy danh sách và đăng câu hỏi Q&A gắn mốc giây video.
 * - **Liên kết luồng:** Frontend gọi từ `learningApi.getSessionDiscussions()`, `createSessionDiscussion()`.
 *   Đọc/Ghi `discussion_threads`, `discussion_posts` và phát sự kiện SSE `qa_created` vào phòng Live.
 */
// 3.8 GET /sessions/:sessionId/discussions
learningRouter.get('/sessions/:sessionId/discussions', requireAuth, async (req, res, next) => {
  try {
    const session = await resolveSession(req.params.sessionId);
    if (!session) {
      res.json([]);
      return;
    }
    const allowed = await assertSessionCohortAccess({
      cohortId: session.cohortId,
      userId: req.user!.id,
      userRole: req.user!.role,
    });
    if (!allowed) {
      res.status(403).json({
        code: 'NOT_ENROLLED_IN_COHORT',
        message: 'Bạn chưa ghi danh vào đợt học này',
      });
      return;
    }
    const formatted = await buildFormattedDiscussions(
      session.id,
      session.sessionOrder,
      session.title,
      String(session.cohortId)
    );
    res.json(formatted);
  } catch (err) {
    next(err);
  }
});

// 3.9 POST /sessions/:sessionId/discussions
const createDiscussionSchema = z.object({
  title: z.string().optional(),
  contentMd: z.string().min(3),
  videoTimestampSec: z.number().int().min(0).optional(),
});

learningRouter.post(
  '/sessions/:sessionId/discussions',
  requireAuth,
  validate(createDiscussionSchema),
  async (req, res, next) => {
    try {
      const session = await resolveSession(req.params.sessionId);
      if (!session) {
        res.status(404).json({
          success: false,
          status: 404,
          code: 'SESSION_NOT_FOUND',
          message: 'Không tìm thấy buổi học',
          error: {
            code: 'SESSION_NOT_FOUND',
            message: 'Không tìm thấy buổi học',
          },
        });
        return;
      }

      const allowed = await assertSessionCohortAccess({
        cohortId: session.cohortId,
        userId: req.user!.id,
        userRole: req.user!.role,
      });
      if (!allowed) {
        res.status(403).json({
          code: 'NOT_ENROLLED_IN_COHORT',
          message: 'Bạn chưa ghi danh vào đợt học này',
        });
        return;
      }

      const authorId = req.user!.id;
      const { title: rawTitle, contentMd, videoTimestampSec } = req.body;
      const title = rawTitle && rawTitle.trim().length >= 3 ? rawTitle.trim() : contentMd.slice(0, 80);
      const tsSec = videoTimestampSec ?? 0;

      const chunks = await db
        .select()
        .from(knowledgeChunks)
        .where(eq(knowledgeChunks.sessionId, session.id))
        .orderBy(asc(knowledgeChunks.chunkIndex))
        .limit(1);

      const aiAnswer = chunks[0]?.content
        ? `Gợi ý từ Trợ giảng AI tại mốc **[${formatSecondsToMmSs(tsSec)}]**: ${chunks[0].content}`
        : `Gợi ý từ Trợ giảng AI tại mốc **[${formatSecondsToMmSs(tsSec)}]**: Câu hỏi của bạn đã được chuyển tới Giảng viên phụ trách lớp để xác thực.`;

      const result = await db.transaction(async (tx) => {
        const [thread] = await tx
          .insert(discussionThreads)
          .values({
            sessionId: session.id,
            authorId,
            title,
            videoTimestampSec: tsSec,
          })
          .returning();

        await tx.insert(discussionPosts).values({
          threadId: thread!.id,
          authorId,
          contentMd,
          isAiGenerated: false,
        });

        await tx.insert(discussionPosts).values({
          threadId: thread!.id,
          authorId: null,
          contentMd: aiAnswer,
          isAiGenerated: true,
          isInstructorVerified: false,
        });

        return thread!;
      });

      const allThreads = await buildFormattedDiscussions(
        session.id,
        session.sessionOrder,
        session.title,
        String(session.cohortId)
      );
      const createdThread = allThreads.find((t) => t.id === String(result.id)) || allThreads[0];
      if (createdThread) {
        broadcastLiveRoomEvent(session.id, 'qa_created', createdThread);
      }

      res.status(201).json({
        threadId: String(result.id),
        status: 'CREATED',
        videoTimestampSec: result.videoTimestampSec,
        thread: createdThread,
      });
    } catch (err) {
      next(err);
    }
  }
);

/**
 * Routes `GET/POST /api/v1/sessions/:sessionId/chat-messages` — Tải và gửi tin nhắn trò chuyện trực tiếp trong phòng Live.
 * - **Liên kết luồng:** Frontend gọi từ `learningApi.getLiveSessionChatMessages()`, `sendLiveSessionChat()`.
 *   Ghi vào `chat_sessions (scope = 'LIVE_COPILOT')`, `chat_messages` và broadcast SSE `chat_message`.
 */
// 3.10 GET /sessions/:sessionId/chat-messages
learningRouter.get('/sessions/:sessionId/chat-messages', requireAuth, async (req, res, next) => {
  try {
    const session = await resolveSession(req.params.sessionId);
    if (!session) {
      res.json([]);
      return;
    }

    const accountId = req.user!.id;
    const userRole = String(req.user!.role || '').trim().toUpperCase();
    if (userRole === 'STUDENT') {
      await ensureEnrollmentsForPaidOrders(accountId);
      const [enr] = await db
        .select()
        .from(enrollments)
        .where(
          and(
            eq(enrollments.accountId, accountId),
            eq(enrollments.cohortId, session.cohortId),
            inArray(enrollments.status, ['ACTIVE', 'COMPLETED'])
          )
        )
        .limit(1);

      if (!enr) {
        res.status(403).json({
          success: false,
          status: 403,
          code: 'NOT_ENROLLED_IN_COHORT',
          message: 'Bạn chưa ghi danh hoặc chưa hoàn tất thanh toán học phí cho đợt học này',
          error: {
            code: 'NOT_ENROLLED_IN_COHORT',
            message: 'Bạn chưa ghi danh hoặc chưa hoàn tất thanh toán học phí cho đợt học này',
          },
        });
        return;
      }
    }

    const liveChatSessions = await db
      .select({
        msgId: chatMessages.id,
        content: chatMessages.content,
        createdAt: chatMessages.createdAt,
        accountId: chatSessions.accountId,
        fullName: userProfiles.fullName,
        role: accounts.role,
      })
      .from(chatMessages)
      .innerJoin(chatSessions, eq(chatMessages.chatSessionId, chatSessions.id))
      .leftJoin(userProfiles, eq(chatSessions.accountId, userProfiles.accountId))
      .leftJoin(accounts, eq(chatSessions.accountId, accounts.id))
      .where(and(eq(chatSessions.sessionId, session.id), eq(chatSessions.scope, 'LIVE_COPILOT')))
      .orderBy(asc(chatMessages.createdAt));

    const dbMapped = liveChatSessions.map((m) => {
      const isStaff = m.role === 'INSTRUCTOR' || m.role === 'ADMIN';
      const roleLabel =
        m.role === 'INSTRUCTOR'
          ? 'Giảng viên'
          : m.role === 'ADMIN'
            ? 'Quản trị viên'
            : 'Học viên';
      const timeLabel = m.createdAt.toLocaleTimeString('vi-VN', {
        hour: '2-digit',
        minute: '2-digit',
      });
      const senderName = m.fullName || 'Học viên';

      return {
        id: String(m.msgId),
        sessionId: String(session.id),
        senderName,
        sender: senderName,
        senderRole: roleLabel,
        roleLabel,
        timeLabel,
        time: timeLabel,
        text: m.content,
        isStaff,
      };
    });

    res.json(dbMapped);
  } catch (err) {
    next(err);
  }
});

// 3.11 POST /sessions/:sessionId/chat-messages
const sendLiveChatSchema = z.object({
  text: z.string().min(1, 'Nội dung tin nhắn không được để trống'),
});

learningRouter.post(
  '/sessions/:sessionId/chat-messages',
  requireAuth,
  validate(sendLiveChatSchema),
  async (req, res, next) => {
    try {
      const session = await resolveSession(req.params.sessionId);
      if (!session) {
        res.status(404).json({
          success: false,
          status: 404,
          code: 'SESSION_NOT_FOUND',
          message: 'Không tìm thấy buổi học',
          error: {
            code: 'SESSION_NOT_FOUND',
            message: 'Không tìm thấy buổi học',
          },
        });
        return;
      }

      const accountId = req.user!.id;
      const { text } = req.body;

      const [profile] = await db
        .select()
        .from(userProfiles)
        .where(eq(userProfiles.accountId, accountId))
        .limit(1);

      let [liveChatSess] = await db
        .select()
        .from(chatSessions)
        .where(
          and(
            eq(chatSessions.accountId, accountId),
            eq(chatSessions.sessionId, session.id),
            eq(chatSessions.scope, 'LIVE_COPILOT')
          )
        )
        .limit(1);

      if (!liveChatSess) {
        const [created] = await db
          .insert(chatSessions)
          .values({
            accountId,
            scope: 'LIVE_COPILOT',
            cohortId: session.cohortId,
            sessionId: session.id,
            title: `Live Chat Buổi ${session.sessionOrder}`,
          })
          .returning();
        liveChatSess = created;
      }

      const [insertedMsg] = await db
        .insert(chatMessages)
        .values({
          chatSessionId: liveChatSess!.id,
          role: 'user',
          content: text,
        })
        .returning();

      const now = insertedMsg?.createdAt ?? new Date();
      const isStaff = req.user!.role === 'INSTRUCTOR' || req.user!.role === 'ADMIN';
      const roleLabel =
        req.user!.role === 'INSTRUCTOR'
          ? 'Giảng viên'
          : req.user!.role === 'ADMIN'
            ? 'Quản trị viên'
            : 'Học viên';
      const timeLabel = now.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
      const senderName = profile?.fullName || req.user!.email;

      const message = {
        id: String(insertedMsg?.id ?? Date.now()),
        sessionId: String(session.id),
        senderName,
        sender: senderName,
        senderRole: roleLabel,
        roleLabel,
        timeLabel,
        time: timeLabel,
        text,
        isStaff,
      };

      broadcastLiveRoomEvent(session.id, 'chat_message', message);

      res.status(201).json(message);
    } catch (err) {
      next(err);
    }
  }
);

/**
 * Route `GET /api/v1/live/sessions/:sessionId` — Khởi tạo & vào Phòng học Trực tuyến (LiveKit SFU + SSE).
 *
 * - **Quy trình từng bước:**
 *   + Bước 1: Kiểm tra quyền ghi danh (Học viên phải có enrollment `ACTIVE`/`COMPLETED`; Giảng viên phải đúng lớp).
 *   + Bước 2: Điểm danh tự động (`session_progress.attended_live = true`) nếu buổi đang `LIVE`, chặn học viên đã bị đuổi (`kickedIdentities`).
 *   + Bước 3: Ký phát JWT LiveKit phân quyền Host/Student (`createLiveKitToken` ở `livekit.service.ts`).
 *   + Bước 4: Đánh dấu hiện diện vào `liveRoom.helpers.ts` (`markParticipantJoinedRoom`) và trả toàn bộ trạng thái phòng (chat, Q&A, transcript, tài liệu, LiveKit token).
 * - **Liên kết luồng (Cross-layer):**
 *   + Frontend gọi từ: `learningApi.getLiveSessionRoom(sessionId)` (`apps/web/src/services/learning.api.ts`).
 *   + Đọc/Ghi DB: `class_sessions`, `cohorts`, `courses`, `enrollments`, `session_progress`, `session_attachments`, `knowledge_chunks`, `chat_messages`, `discussion_threads`.
 */
// 3.12 GET /live/sessions/:sessionId (Phòng học trực tuyến — check quyền + LiveKit token + state thật)
learningRouter.get('/live/sessions/:sessionId', requireAuth, async (req, res, next) => {
  try {
    const session = await resolveSession(req.params.sessionId);
    if (!session) {
      res.status(404).json({
        success: false,
        status: 404,
        code: 'SESSION_NOT_FOUND',
        message: 'Không tìm thấy buổi học trực tuyến',
        error: {
          code: 'SESSION_NOT_FOUND',
          message: 'Không tìm thấy buổi học trực tuyến',
        },
      });
      return;
    }

    const accountId = req.user!.id;
    const userRole = String(req.user!.role || '').trim().toUpperCase();
    const [cohort] = await db
      .select()
      .from(cohorts)
      .where(eq(cohorts.id, session.cohortId))
      .limit(1);

    if (userRole === 'STUDENT') {
      await ensureEnrollmentsForPaidOrders(accountId);
      const [enr] = await db
        .select()
        .from(enrollments)
        .where(
          and(
            eq(enrollments.accountId, accountId),
            eq(enrollments.cohortId, session.cohortId),
            inArray(enrollments.status, ['ACTIVE', 'COMPLETED'])
          )
        )
        .limit(1);

      if (!enr) {
        const message = 'Bạn chưa ghi danh hoặc chưa hoàn tất thanh toán học phí cho đợt học này';
        res.status(403).json({
          success: false,
          status: 403,
          code: 'NOT_ENROLLED_IN_COHORT',
          message,
          cohort: cohort
            ? { id: String(cohort.id), code: cohort.code, name: cohort.name }
            : undefined,
          error: {
            code: 'NOT_ENROLLED_IN_COHORT',
            message,
          },
        });
        return;
      }
    }

    const [
      courseRows,
      profileRows,
      attachments,
      chunks,
      discussions,
      liveChatRows,
      getStaffForInstructor,
    ] = await Promise.all([
      cohort
        ? db.select().from(courses).where(eq(courses.id, cohort.courseId)).limit(1)
        : Promise.resolve([]),
      db.select().from(userProfiles).where(eq(userProfiles.accountId, accountId)).limit(1),
      db.select().from(sessionAttachments).where(eq(sessionAttachments.sessionId, session.id)),
      db
        .select()
        .from(knowledgeChunks)
        .where(eq(knowledgeChunks.sessionId, session.id))
        .orderBy(asc(knowledgeChunks.chunkIndex)),
      buildFormattedDiscussions(
        session.id,
        session.sessionOrder,
        session.title,
        String(session.cohortId)
      ),
      db
        .select({
          msgId: chatMessages.id,
          content: chatMessages.content,
          createdAt: chatMessages.createdAt,
          accountId: chatSessions.accountId,
          fullName: userProfiles.fullName,
          role: accounts.role,
        })
        .from(chatMessages)
        .innerJoin(chatSessions, eq(chatMessages.chatSessionId, chatSessions.id))
        .leftJoin(userProfiles, eq(chatSessions.accountId, userProfiles.accountId))
        .leftJoin(accounts, eq(chatSessions.accountId, accounts.id))
        .where(and(eq(chatSessions.sessionId, session.id), eq(chatSessions.scope, 'LIVE_COPILOT')))
        .orderBy(asc(chatMessages.createdAt)),
      buildInstructorStaffMap(),
    ]);

    const course = courseRows[0];
    const currentProfile = profileRows[0];
    const staffInfo = getStaffForInstructor(session.instructorId);
    const roomState = getLiveRoomState(session.id);
    const isHost =
      userRole === 'ADMIN' ||
      (userRole === 'INSTRUCTOR' &&
        (cohort ? cohort.instructorId === accountId : session.instructorId === accountId));

    if (userRole === 'INSTRUCTOR' && !isHost) {
      res.status(403).json({
        success: false,
        status: 403,
        code: 'FORBIDDEN_NOT_COHORT_INSTRUCTOR',
        message: 'Bạn không phải Giảng viên phụ trách đợt học này.',
      });
      return;
    }

    if (userRole === 'STUDENT' && session.status === 'LIVE') {
      await db
        .insert(sessionProgress)
        .values({
          accountId,
          sessionId: session.id,
          lastPositionSec: 0,
          maxWatchedSec: 0,
          attendedLive: true,
          isCompleted: false,
          lastActivityAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [sessionProgress.accountId, sessionProgress.sessionId],
          set: {
            attendedLive: true,
            lastActivityAt: new Date(),
          },
        });
    }

    if (
      !isHost &&
      (roomState.kickedIdentities.includes(String(accountId)) ||
        roomState.kickedIdentities.includes(`acc-${accountId}`))
    ) {
      const kickedMsg =
        'Giảng viên đã mời bạn rời khỏi phòng học trực tuyến của buổi học này.';
      res.status(403).json({
        success: false,
        status: 403,
        code: 'KICKED_FROM_SESSION',
        message: kickedMsg,
        error: {
          code: 'KICKED_FROM_SESSION',
          message: kickedMsg,
        },
      });
      return;
    }

    const roomName = session.livekitRoomName || `live-session-${session.id}`;
    const livekitServerUrl = (env.LIVEKIT_API_URL || '').trim();
    const livekitToken = await createLiveKitToken({
      roomName,
      participantIdentity: `acc-${accountId}`,
      participantName: currentProfile?.fullName || req.user!.email,
      isHost,
    });
    const callerRole = String(req.user?.role || '').toUpperCase();
    const canPreviewDraft = callerRole === 'INSTRUCTOR' || callerRole === 'ADMIN';
    const effectiveVideoKey =
      session.status !== 'SCHEDULED' || canPreviewDraft ? session.videoR2Key : null;
    const videoSource = resolvePlayableVideoSource(effectiveVideoKey, session.sessionOrder);
    const labels = cohort
      ? formatScheduleLabels(cohort.scheduleSlots)
      : { scheduleLabel: '', timeRangeLabel: '' };

    const chatMessagesDto = liveChatRows.map((m) => {
      const isStaff = m.role === 'INSTRUCTOR' || m.role === 'ADMIN';
      const roleLabel =
        m.role === 'INSTRUCTOR'
          ? 'Giảng viên'
          : m.role === 'ADMIN'
            ? 'Quản trị viên'
            : 'Học viên';
      const timeLabel = m.createdAt.toLocaleTimeString('vi-VN', {
        hour: '2-digit',
        minute: '2-digit',
      });
      return {
        id: String(m.msgId),
        sessionId: String(session.id),
        senderName: m.fullName || 'Học viên',
        sender: m.fullName || 'Học viên',
        senderRole: roleLabel,
        roleLabel,
        timeLabel,
        time: timeLabel,
        text: m.content,
        isStaff,
      };
    });

    const hasSavedVideo = Boolean((effectiveVideoKey || '').trim());
    const transcript = hasSavedVideo
      ? chunks.map((ch, idx) => {
          const sec = ch.startSec ?? idx * 15 + 10;
          const slidePage = ch.pageNumber ?? idx * 4 + 8;
          return {
            id: `cue-${ch.id}`,
            sec,
            timeLabel: formatSecondsToMmSs(sec),
            speaker: staffInfo.instructorName,
            text: ch.content,
            slidePage,
          };
        })
      : [];

    const callerFullName =
      currentProfile?.fullName || (isHost ? staffInfo.instructorName : req.user!.email);
    const participants = markParticipantJoinedRoom(session.id, {
      accountId: String(accountId),
      fullName: callerFullName,
      role: userRole,
      roleLabel: isHost ? 'Giảng viên' : 'Học viên',
      avatarUrl:
        currentProfile?.avatarUrl ||
        (isHost ? staffInfo.instructorAvatarUrl : undefined),
      isHost,
    });

    res.json({
      session: mapClassSessionDto(session, {
        hostInstructorName: staffInfo.instructorName,
        attachmentsCount: attachments.length,
      }),
      cohort: cohort
        ? {
            id: String(cohort.id),
            courseId: String(cohort.courseId),
            instructorId: String(cohort.instructorId),
            courseTitle: course?.title || cohort.name,
            code: cohort.code,
            name: cohort.name,
            status: cohort.status,
            enrolledCount: cohort.enrolledCount,
            scheduleLabel: labels.scheduleLabel,
            timeRangeLabel: labels.timeRangeLabel,
            instructorName: staffInfo.instructorName,
            instructorHeadline: staffInfo.instructorHeadline,
            instructorAvatarUrl: staffInfo.instructorAvatarUrl,
            staff: staffInfo.staff,
          }
        : null,
      participants,
      participantCount: participants.length,
      isHost,
      video: videoSource,
      livekit: {
        roomName,
        token: livekitToken,
        serverUrl: livekitServerUrl,
        enabled: Boolean(livekitServerUrl),
      },
      roomState: getLiveRoomState(session.id),
      chatMessages: chatMessagesDto,
      discussions: discussions.map((d) => ({
        ...d,
        votes: roomState.questionVotes[d.id] ?? (d.verifiedByStaff ? 3 : 1),
      })),
      transcript,
      attachments: attachments.map((att) => {
        const fileType = inferMaterialFileType(att.fileName, att.mimeType);
        const sizeStr = `${(att.fileSizeBytes / (1024 * 1024)).toFixed(1)} MB`;
        return {
          id: String(att.id),
          cohortId: String(session.cohortId),
          sessionId: String(session.id),
          sessionOrder: session.sessionOrder,
          title: att.fileName,
          fileName: att.fileName,
          fileType,
          type: fileType,
          mimeType: att.mimeType,
          fileSize: sizeStr,
          sizeLabel: sizeStr,
          fileSizeBytes: att.fileSizeBytes,
          downloadUrl: buildAttachmentDownloadUrl(att.r2ObjectKey),
          updatedAt: att.createdAt.toLocaleDateString('vi-VN'),
        };
      }),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * Route `GET /api/v1/live/sessions/:sessionId/events` — Kênh Server-Sent Events (SSE) đẩy sự kiện phòng học theo thời gian thực.
 * - **Lưu ý xác thực:** Vì `EventSource` chuẩn trình duyệt không gắn được header `Authorization`, endpoint hỗ trợ đọc JWT qua `?token=...`.
 * - **Liên kết luồng:** Frontend kết nối qua `learningApi.getLiveEventsUrl(sessionId)` -> đăng ký vào `registerLiveRoomClient()` (`liveRoom.helpers.ts`).
 */
// 3.13 GET /live/sessions/:sessionId/events (SSE stream for live chat, Q&A, hand-raise, reactions, status, presence)
learningRouter.get('/live/sessions/:sessionId/events', optionalAuth, async (req, res, next) => {
  try {
    let authUser = req.user;
    if (!authUser && typeof req.query.token === 'string' && req.query.token.trim()) {
      try {
        const decoded = jwt.verify(req.query.token.trim(), env.JWT_ACCESS_SECRET) as {
          sub?: string | number;
          id?: number;
          email?: string;
          role?: string;
        };
        const uid = Number(decoded.sub ?? decoded.id);
        if (Number.isFinite(uid) && uid > 0) {
          authUser = {
            id: uid,
            email: decoded.email || '',
            role: (decoded.role || 'STUDENT') as 'STUDENT' | 'INSTRUCTOR' | 'ADMIN',
          };
        }
      } catch {
        // Invalid token falls through to 401
      }
    }

    if (!authUser) {
      res.status(401).json({
        success: false,
        status: 401,
        code: 'UNAUTHORIZED',
        message: 'Vui lòng đăng nhập để kết nối phòng học trực tuyến',
      });
      return;
    }

    const session = await resolveSession(req.params.sessionId);
    if (!session) {
      res.status(404).json({
        success: false,
        status: 404,
        code: 'SESSION_NOT_FOUND',
        message: 'Không tìm thấy buổi học',
      });
      return;
    }

    const userRole = String(authUser.role || '').trim().toUpperCase();
    if (userRole === 'STUDENT') {
      await ensureEnrollmentsForPaidOrders(authUser.id);
      const [enr] = await db
        .select()
        .from(enrollments)
        .where(
          and(
            eq(enrollments.accountId, authUser.id),
            eq(enrollments.cohortId, session.cohortId),
            inArray(enrollments.status, ['ACTIVE', 'COMPLETED'])
          )
        )
        .limit(1);
      if (!enr) {
        res.status(403).json({
          success: false,
          status: 403,
          code: 'NOT_ENROLLED_IN_COHORT',
          message: 'Bạn chưa ghi danh vào đợt học này',
        });
        return;
      }
    }

    const [[profile], getStaffForInstructor] = await Promise.all([
      db
        .select()
        .from(userProfiles)
        .where(eq(userProfiles.accountId, authUser.id))
        .limit(1),
      buildInstructorStaffMap(),
    ]);
    const isHost =
      userRole === 'ADMIN' ||
      (userRole === 'INSTRUCTOR' && session.instructorId === authUser.id);
    if (userRole === 'INSTRUCTOR' && !isHost) {
      res.status(403).json({
        success: false,
        status: 403,
        code: 'FORBIDDEN_NOT_COHORT_INSTRUCTOR',
        message: 'Bạn không phải Giảng viên phụ trách buổi học này',
      });
      return;
    }
    const staffInfo = getStaffForInstructor(session.instructorId);

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const unregister = registerLiveRoomClient(session.id, res, {
      accountId: String(authUser.id),
      fullName: profile?.fullName || (isHost ? staffInfo.instructorName : authUser.email),
      role: userRole,
      roleLabel: isHost ? 'Giảng viên' : 'Học viên',
      avatarUrl:
        profile?.avatarUrl || (isHost ? staffInfo.instructorAvatarUrl : undefined),
      isHost,
    });

    const initialState = getLiveRoomState(session.id);
    res.write(`event: room_state\ndata: ${JSON.stringify(initialState)}\n\n`);

    const heartbeat = setInterval(() => {
      try {
        res.write(': keepalive\n\n');
      } catch {
        clearInterval(heartbeat);
        unregister();
      }
    }, 25_000);

    req.on('close', () => {
      clearInterval(heartbeat);
      unregister();
    });
  } catch (err) {
    next(err);
  }
});

/**
 * Routes `POST /live/sessions/:sessionId/hand-raise`, `/reactions`, `/live/discussions/:threadId/upvote`
 * — Các tương tác tức thời trong phòng Live (giơ tay, thả cảm xúc, bình chọn câu hỏi Q&A) gọi `liveRoom.helpers.ts` để broadcast SSE.
 * - **Liên kết luồng:** Frontend gọi từ `learningApi.setLiveHandRaise()`, `sendLiveReaction()`, `upvoteLiveDiscussion()`.
 */
// 3.14 POST /live/sessions/:sessionId/hand-raise
const handRaiseSchema = z.object({
  raised: z.boolean(),
});

learningRouter.post(
  '/live/sessions/:sessionId/hand-raise',
  requireAuth,
  validate(handRaiseSchema),
  async (req, res, next) => {
    try {
      const session = await resolveSession(req.params.sessionId);
      if (!session) {
        res.status(404).json({
          success: false,
          status: 404,
          code: 'SESSION_NOT_FOUND',
          message: 'Không tìm thấy buổi học',
        });
        return;
      }

      const [profile] = await db
        .select()
        .from(userProfiles)
        .where(eq(userProfiles.accountId, req.user!.id))
        .limit(1);

      const raisedHands = setHandRaiseState(session.id, {
        accountId: String(req.user!.id),
        fullName: profile?.fullName || req.user!.email,
        role: req.user!.role,
        raised: req.body.raised,
      });

      res.json({
        raised: req.body.raised,
        raisedHands,
      });
    } catch (err) {
      next(err);
    }
  }
);

// 3.15 POST /live/sessions/:sessionId/reactions
const reactionSchema = z.object({
  label: z.string().min(1).max(60),
});

learningRouter.post(
  '/live/sessions/:sessionId/reactions',
  requireAuth,
  validate(reactionSchema),
  async (req, res, next) => {
    try {
      const session = await resolveSession(req.params.sessionId);
      if (!session) {
        res.status(404).json({
          success: false,
          status: 404,
          code: 'SESSION_NOT_FOUND',
          message: 'Không tìm thấy buổi học',
        });
        return;
      }

      const [profile] = await db
        .select()
        .from(userProfiles)
        .where(eq(userProfiles.accountId, req.user!.id))
        .limit(1);

      const reaction = addLiveReaction(
        session.id,
        profile?.fullName || req.user!.email,
        req.body.label
      );

      res.status(201).json({ reaction });
    } catch (err) {
      next(err);
    }
  }
);

// 3.16 POST /live/discussions/:threadId/upvote
learningRouter.post('/live/discussions/:threadId/upvote', requireAuth, async (req, res, next) => {
  try {
    const threadId = Number(req.params.threadId);
    const [thread] = await db
      .select()
      .from(discussionThreads)
      .where(eq(discussionThreads.id, threadId))
      .limit(1);

    if (!thread) {
      res.status(404).json({
        success: false,
        status: 404,
        code: 'THREAD_NOT_FOUND',
        message: 'Không tìm thấy câu hỏi thảo luận',
      });
      return;
    }

    const votes = upvoteLiveDiscussion(thread.sessionId, thread.id);
    res.json({ threadId: String(thread.id), votes });
  } catch (err) {
    next(err);
  }
});

/**
 * Route `POST /api/v1/live/guest/verify` — Xác thực mã mời JWT của Diễn giả Khách mời và cấp LiveKit Token tham gia phòng Live.
 * - **Bảo mật:** Bắt buộc xác minh chữ ký JWT bằng `JWT_ACCESS_SECRET` (do Giảng viên tạo ở `teach.routes.ts`), chống vào phòng trái phép.
 * - **Liên kết luồng:** Frontend gọi từ `learningApi.verifyGuestSpeakerToken()` -> gọi `createGuestSpeakerToken()` (`livekit.service.ts`).
 */
// 3.17 POST /live/guest/verify — Requires cryptographically signed JWT invite token!
const verifyGuestSchema = z.object({
  token: z.string().optional(),
  inviteToken: z.string().optional(),
  sessionId: z.union([z.string(), z.number()]).optional(),
  guestDisplayName: z.string().optional(),
  guestRoleHeadline: z.string().optional(),
});

learningRouter.post(
  '/live/guest/verify',
  validate(verifyGuestSchema),
  async (req, res, next) => {
    try {
      const rawToken = (req.body.token || req.body.inviteToken || '').trim();
      if (!rawToken) {
        res.status(401).json({
          valid: false,
          verified: false,
          code: 'MISSING_GUEST_INVITE_TOKEN',
          message: 'Thiếu mã mời Diễn giả Khách mời hợp lệ.',
        });
        return;
      }

      let decodedSessionId: string | number | undefined;
      let decodedRoleLabel = req.body.guestRoleHeadline || 'Diễn giả Khách mời Doanh nghiệp';
      let decodedGuestName = req.body.guestDisplayName || 'Diễn giả Khách mời';

      try {
        const decoded = jwt.verify(rawToken, env.JWT_ACCESS_SECRET) as {
          sessionId?: number | string;
          guestRoleHeadline?: string;
          guestDisplayName?: string;
          role?: string;
        };
        if (!decoded.sessionId) {
          res.status(401).json({
            valid: false,
            verified: false,
            code: 'INVALID_GUEST_INVITE_TOKEN',
            message: 'Mã mời không chứa thông tin buổi học hợp lệ.',
          });
          return;
        }
        decodedSessionId = decoded.sessionId;
        if (decoded.guestRoleHeadline) decodedRoleLabel = decoded.guestRoleHeadline;
        if (decoded.guestDisplayName && !req.body.guestDisplayName) {
          decodedGuestName = decoded.guestDisplayName;
        }
      } catch {
        res.status(401).json({
          valid: false,
          verified: false,
          code: 'INVALID_GUEST_INVITE_TOKEN',
          message: 'Mã mời Khách mời không hợp lệ hoặc đã hết hạn.',
        });
        return;
      }

      const session = await resolveSession(decodedSessionId);
      if (!session) {
        res.status(404).json({
          valid: false,
          verified: false,
          message: 'Không tìm thấy phòng học trực tuyến.',
        });
        return;
      }

      const [getStaffForInstructor, [cohort]] = await Promise.all([
        buildInstructorStaffMap(),
        db.select().from(cohorts).where(eq(cohorts.id, session.cohortId)).limit(1),
      ]);
      const staffInfo = getStaffForInstructor(session.instructorId);
      const roomName = session.livekitRoomName || `live-session-${session.id}`;
      const livekitServerUrl = (env.LIVEKIT_API_URL || '').trim();
      const guestLivekitToken = await createGuestSpeakerToken({
        roomName,
        guestName: decodedGuestName,
      });

      res.json({
        valid: true,
        verified: true,
        sessionId: String(session.id),
        cohortId: String(session.cohortId),
        cohortName: cohort?.name || '',
        cohortCode: cohort?.code || '',
        sessionTitle: session.title,
        hostInstructorName: staffInfo.instructorName,
        guestDisplayName: decodedGuestName,
        guestRoleLabel: decodedRoleLabel,
        guestRoleHeadline: decodedRoleLabel,
        livekit: {
          roomName,
          token: guestLivekitToken,
          serverUrl: livekitServerUrl,
          enabled: Boolean(livekitServerUrl),
        },
        joinedAt: new Date().toISOString(),
      });
    } catch (err) {
      next(err);
    }
  }
);

/**
 * Route `POST /api/v1/webhooks/livekit` — Tiếp nhận Webhook từ LiveKit Cloud (đặc biệt sự kiện `egress_ended`).
 * - **Mục tiêu:** Khi LiveKit hoàn tất xuất file ghi hình MP4 lên Cloudflare R2, tự động cập nhật `class_sessions.video_r2_key`
 *   & chuyển `status = 'REPLAY_READY'`, đồng thời broadcast SSE `session_status` để cả lớp thấy bản ghi ngay lập tức.
 * - **Bảo mật:** Xác thực chữ ký header `Authorization` qua `getWebhookReceiver()` (`livekit.service.ts`) ở môi trường Production.
 */
// 3.18 POST /webhooks/livekit (LiveKit Cloud room & egress webhook receiver)
learningRouter.post('/webhooks/livekit', async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization || req.headers.Authorization;
    const authStr = Array.isArray(authHeader) ? authHeader[0] : authHeader;

    if (env.NODE_ENV === 'production' || authStr) {
      if (!authStr) {
        res.status(401).json({ code: 'MISSING_LIVEKIT_SIGNATURE', message: 'Missing Authorization' });
        return;
      }
      try {
        const receiver = getWebhookReceiver();
        if (receiver) {
          await receiver.receive(JSON.stringify(req.body || {}), authStr);
        }
      } catch {
        if (env.NODE_ENV === 'production') {
          res.status(401).json({ code: 'INVALID_LIVEKIT_SIGNATURE', message: 'Invalid signature' });
          return;
        }
      }
    }

    const body = (req.body || {}) as {
      event?: string;
      room?: { name?: string };
      egressInfo?: {
        egressId?: string;
        roomName?: string;
        fileResults?: Array<{ filename?: string; location?: string }>;
      };
    };

    const eventType = String(body.event || '');
    const roomName = body.room?.name || body.egressInfo?.roomName || '';

    if (roomName) {
      const [session] = await db
        .select()
        .from(classSessions)
        .where(eq(classSessions.livekitRoomName, roomName))
        .limit(1);

      if (session && eventType === 'egress_ended') {
        const fileRes = body.egressInfo?.fileResults?.[0];
        const objectKey = fileRes?.filename || '';
        const publicUrl = objectKey ? getR2PublicObjectUrl(objectKey) : fileRes?.location || '';

        if (publicUrl) {
          await db
            .update(classSessions)
            .set({
              videoR2Key: publicUrl,
              status: 'REPLAY_READY',
              updatedAt: new Date(),
            })
            .where(eq(classSessions.id, session.id));

          updateLiveRecordingState(session.id, {
            isRecording: false,
            egressId: body.egressInfo?.egressId,
            objectKey: objectKey || undefined,
            publicUrl,
            stoppedAt: new Date().toISOString(),
          });

          const roomState = getLiveRoomState(session.id);
          broadcastLiveRoomEvent(session.id, 'session_status', {
            sessionId: String(session.id),
            status: 'REPLAY_READY',
            videoUrl: publicUrl,
            playbackType: 'MP4',
            hostBroadcast: roomState.hostBroadcast,
          });
        }
      }
    }

    res.status(200).json({ received: true, event: eventType });
  } catch (err) {
    next(err);
  }
});

/**
 * Route `POST /api/v1/live/sessions/:sessionId/rtc-signal` — Chuyển tiếp tín hiệu WebRTC (`offer`/`answer`/`ice-candidate`) qua SSE.
 * - **Liên kết luồng:** Frontend gọi từ `learningApi.sendLiveRtcSignal()` -> `relayWebRtcSignal()` (`liveRoom.helpers.ts`).
 */
// 3.19 POST /live/sessions/:sessionId/rtc-signal (WebRTC signaling between Instructor and Students)
const rtcSignalSchema = z.object({
  targetAccountId: z.union([z.string(), z.number()]).optional(),
  signalType: z.enum(['offer', 'answer', 'ice-candidate', 'request-offer', 'media-stopped']),
  sdp: z.any().optional(),
  candidate: z.any().optional(),
});

learningRouter.post(
  '/live/sessions/:sessionId/rtc-signal',
  requireAuth,
  validate(rtcSignalSchema),
  async (req, res, next) => {
    try {
      const session = await resolveSession(req.params.sessionId);
      if (!session) {
        res.status(404).json({
          success: false,
          status: 404,
          code: 'SESSION_NOT_FOUND',
          message: 'Không tìm thấy buổi học',
        });
        return;
      }

      const [profile] = await db
        .select()
        .from(userProfiles)
        .where(eq(userProfiles.accountId, req.user!.id))
        .limit(1);

      const userRole = String(req.user!.role || '').trim().toUpperCase();
      const isHost =
        userRole === 'ADMIN' ||
        (userRole === 'INSTRUCTOR' && session.instructorId === req.user!.id);

      relayWebRtcSignal(session.id, {
        fromAccountId: String(req.user!.id),
        fromName: profile?.fullName || req.user!.email,
        isHost,
        targetAccountId:
          req.body.targetAccountId !== undefined
            ? String(req.body.targetAccountId)
            : undefined,
        signalType: req.body.signalType,
        sdp: req.body.sdp,
        candidate: req.body.candidate,
      });

      res.json({ relayed: true });
    } catch (err) {
      next(err);
    }
  }
);

/**
 * Route `POST /api/v1/live/sessions/:sessionId/media-sync` — Đồng bộ trạng thái Camera/Micro/Chia sẻ màn hình & luồng âm thanh dự phòng của Giảng viên.
 * - **Lưu ý quan trọng:** Nếu Giảng viên bật cam/mic/chia sẻ màn hình khi buổi học vẫn ở `SCHEDULED`, Backend tự chuyển `class_sessions.status -> 'LIVE'` và broadcast SSE.
 * - **Liên kết luồng:** Frontend gọi từ `learningApi.syncLiveHostMedia()` -> `updateHostMediaState()` / `relayLiveAudioChunk()`.
 */
// 3.20 POST /live/sessions/:sessionId/media-sync (Real-time camera/screen frame & audio chunk sync)
const mediaSyncSchema = z.object({
  camOn: z.boolean().optional(),
  micOn: z.boolean().optional(),
  screenSharing: z.boolean().optional(),
  mirrorCam: z.boolean().optional(),
  cameraFrameDataUrl: z.string().max(900_000).optional(),
  screenFrameDataUrl: z.string().max(1_200_000).optional(),
  audioChunkBase64: z.string().max(900_000).optional(),
  audioMimeType: z.string().max(120).optional(),
  audioSeq: z.number().int().optional(),
});

learningRouter.post(
  '/live/sessions/:sessionId/media-sync',
  requireAuth,
  validate(mediaSyncSchema),
  async (req, res, next) => {
    try {
      const session = await resolveSession(req.params.sessionId);
      if (!session) {
        res.status(404).json({
          success: false,
          status: 404,
          code: 'SESSION_NOT_FOUND',
          message: 'Không tìm thấy buổi học',
        });
        return;
      }

      const [profile] = await db
        .select()
        .from(userProfiles)
        .where(eq(userProfiles.accountId, req.user!.id))
        .limit(1);

      const userRole = String(req.user!.role || '').trim().toUpperCase();
      const isHost =
        userRole === 'ADMIN' ||
        (userRole === 'INSTRUCTOR' && session.instructorId === req.user!.id);
      const senderName = profile?.fullName || req.user!.email;

      if (
        isHost &&
        (req.body.camOn !== undefined ||
          req.body.micOn !== undefined ||
          req.body.screenSharing !== undefined ||
          req.body.cameraFrameDataUrl !== undefined ||
          req.body.screenFrameDataUrl !== undefined)
      ) {
        // CRITICAL SYNC FIX: If host turns on camera/mic/screen while session is still SCHEDULED,
        // automatically transition DB session.status -> 'LIVE' and broadcast SSE so students see it immediately!
        const isBroadcastingMedia = Boolean(
          req.body.camOn || req.body.micOn || req.body.screenSharing
        );
        if (isBroadcastingMedia && session.status === 'SCHEDULED') {
          await db
            .update(classSessions)
            .set({ status: 'LIVE', updatedAt: new Date() })
            .where(eq(classSessions.id, session.id));

          broadcastLiveRoomEvent(session.id, 'session_status', {
            sessionId: String(session.id),
            status: 'LIVE',
            hostBroadcast: getLiveRoomState(session.id).hostBroadcast,
          });
        }

        updateHostMediaState(session.id, {
          camOn: req.body.camOn,
          micOn: req.body.micOn,
          screenSharing: req.body.screenSharing,
          mirrorCam: req.body.mirrorCam,
          cameraFrameDataUrl: req.body.cameraFrameDataUrl,
          screenFrameDataUrl: req.body.screenFrameDataUrl,
          hostAccountId: String(req.user!.id),
          hostName: senderName,
        });
      }

      if (req.body.audioChunkBase64) {
        relayLiveAudioChunk(session.id, {
          fromAccountId: String(req.user!.id),
          fromName: senderName,
          isHost,
          mimeType: req.body.audioMimeType || 'audio/webm;codecs=opus',
          audioBase64: req.body.audioChunkBase64,
          seq: req.body.audioSeq ?? Date.now(),
        });
      }

      res.json({
        synced: true,
        sessionStatus:
          isHost &&
          Boolean(req.body.camOn || req.body.micOn || req.body.screenSharing) &&
          session.status === 'SCHEDULED'
            ? 'LIVE'
            : session.status,
        hostMedia: getLiveRoomState(session.id).hostMedia,
      });
    } catch (err) {
      next(err);
    }
  }
);

/**
 * Route `POST /api/v1/live/sessions/:sessionId/recording/presign` — Cấp Presigned PUT URL Cloudflare R2 cho trình duyệt Giảng viên upload video lớn thẳng lên R2 (vượt giới hạn 15MB JSON body).
 * - **Liên kết luồng:** Gọi `createR2PresignedPutUrl()` (`apps/api/src/integrations/r2.service.ts`), chỉ cho phép Host/Giảng viên phụ trách.
 */
// 3.21 POST /live/sessions/:sessionId/recording/presign — Direct browser-to-R2 PUT presign (no 15mb JSON limit!)
const presignRecordingSchema = z.object({
  fileName: z.string().optional(),
  contentType: z.string().default('video/mp4'),
});

learningRouter.post(
  '/live/sessions/:sessionId/recording/presign',
  requireAuth,
  validate(presignRecordingSchema),
  async (req, res, next) => {
    try {
      const session = await resolveSession(req.params.sessionId);
      if (!session) {
        res.status(404).json({ code: 'SESSION_NOT_FOUND', message: 'Không tìm thấy buổi học' });
        return;
      }

      const userRole = String(req.user!.role || '').trim().toUpperCase();
      const isHost =
        userRole === 'ADMIN' ||
        (userRole === 'INSTRUCTOR' && session.instructorId === req.user!.id);
      if (!isHost) {
        res.status(403).json({
          code: 'FORBIDDEN_NOT_COHORT_INSTRUCTOR',
          message: 'Chỉ giảng viên phụ trách mới được tải bản ghi buổi học',
        });
        return;
      }

      if (!isR2Configured()) {
        res.status(503).json({
          code: 'R2_NOT_CONFIGURED',
          message: 'Chưa cấu hình kho lưu trữ Cloudflare R2 trên máy chủ.',
        });
        return;
      }

      const ext = req.body.contentType.includes('webm') ? 'webm' : 'mp4';
      const objectKey = `recordings/session-${session.id}/replay-${Date.now()}.${ext}`;
      const presigned = createR2PresignedPutUrl({
        objectKey,
        contentType: req.body.contentType,
        expiresInSeconds: 3600,
      });

      res.json({
        sessionId: String(session.id),
        objectKey: presigned.objectKey,
        presignedUploadUrl: presigned.uploadUrl,
        uploadUrl: presigned.uploadUrl,
        publicUrl: presigned.publicUrl,
      });
    } catch (err) {
      next(err);
    }
  }
);

// 3.12 GET /me/recommendations/courses — Khuyến nghị khóa học cá nhân hóa đa tín hiệu (Hybrid V2)
learningRouter.get('/me/recommendations/courses', requireAuth, async (req, res, next) => {
  try {
    const topK = Math.max(1, Math.min(8, Number(req.query.topK) || 4));
    const includeEnrolled = String(req.query.includeEnrolled || '').toLowerCase() === 'true';
    const result = await getPersonalizedCourseRecommendations({
      accountId: req.user!.id,
      topK,
      excludeEnrolled: !includeEnrolled,
      correlationId: req.correlationId,
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// 3.13 POST /interactions/track — Ghi nhận lịch sử tương tác khám phá & học tập của người học
const trackInteractionSchema = z.object({
  interactionType: z.enum([
    'COURSE_VIEW',
    'SEARCH_QUERY',
    'CATEGORY_FILTER',
    'SKILL_FILTER',
    'ADVISOR_INQUIRY',
    'RECOMMENDATION_CLICK',
    'CAREER_GOAL_UPDATE',
    'VIDEO_WATCH_PROGRESS',
    'QUIZ_ATTEMPT_SUBMIT',
    'TUTOR_QUESTION',
    'REMINDER_ACTED',
  ]),
  courseIdOrSlug: z.union([z.string(), z.number()]).optional(),
  cohortId: z.number().int().positive().optional(),
  sessionId: z.number().int().positive().optional(),
  queryText: z.string().max(300).optional(),
  weight: z.number().min(0.1).max(5).optional(),
  metadata: z.record(z.unknown()).optional(),
});

learningRouter.post(
  '/interactions/track',
  optionalAuth,
  validate(trackInteractionSchema),
  async (req, res, next) => {
    try {
      const out = await recordLearnerInteraction({
        accountId: req.user?.id ?? null,
        interactionType: req.body.interactionType,
        courseIdOrSlug: req.body.courseIdOrSlug,
        cohortId: req.body.cohortId,
        sessionId: req.body.sessionId,
        queryText: req.body.queryText,
        weight: req.body.weight,
        metadata: req.body.metadata,
      });
      res.json({ success: true, recorded: out.recorded });
    } catch (err) {
      next(err);
    }
  }
);

// 3.14 POST /me/notifications/:notificationId/act — Ghi nhận học viên đã bấm vào thông báo nhắc học AI và quay lại học
learningRouter.post('/me/notifications/:notificationId/act', requireAuth, async (req, res, next) => {
  try {
    const notifIdNum = Number(req.params.notificationId);
    if (!Number.isFinite(notifIdNum) || notifIdNum <= 0) {
      res.status(400).json({ code: 'INVALID_NOTIFICATION_ID', message: 'Mã thông báo không hợp lệ' });
      return;
    }
    const result = await attributeReminderActedForStudent({
      accountId: req.user!.id,
      notificationId: notifIdNum,
      triggerSource: 'NOTIFICATION_CLICK',
    });
    res.json({
      id: String(notifIdNum),
      isRead: true,
      readAt: result.actedAtIso,
      actedAt: result.actedAtIso,
      attributedCount: result.attributedCount,
    });
  } catch (err) {
    next(err);
  }
});

// 3.15 GET /me/study-recommendations — Lộ trình ôn tập lỗ hổng kiến thức & hoạt động học tập cá nhân hóa
learningRouter.get('/me/study-recommendations', requireAuth, async (req, res, next) => {
  try {
    await ensureEnrollmentsForPaidOrders(req.user!.id);
    const plan = await getPersonalizedStudyPlan(req.user!.id);
    res.json(plan);
  } catch (err) {
    next(err);
  }
});

