/**
 * ============================================================================
 * TỆP: apps/api/src/modules/assessment/assessment.routes.ts
 * VAI TRÒ TRONG KIẾN TRÚC 3 TẦNG:
 *   - Tầng Backend (`apps/api`) — Module Đánh giá Năng lực, Chấm bài tự động,
 *     Giám sát Thi AI Proctoring 2 tầng và Cấp Chứng chỉ Ký số HMAC-SHA256.
 *   - Triển khai các quy tắc học thuật cốt lõi:
 *     1. **Bảo mật đề thi:** Tuyệt đối KHÔNG trả về `correctIndex` / `explanationMd`
 *        khi học viên tải đề (`GET /assessments/:id`); chỉ mở lời giải sau khi nộp bài.
 *     2. **Chấm bài thống nhất (`gradeAndRecordAssessmentSubmission`):**
 *        - Cập nhật điểm kỹ năng tiến bộ bằng thuật toán **Elo-IRT 2PL** (`skillMasteryModel.ts`).
 *        - **Quy tắc hoàn thành buổi >= 70%:** Khi Quiz buổi đạt `scorePercent >= passScorePct` (70%),
 *          tự động đánh dấu `session_progress.is_completed = true`.
 *        - **Kỳ thi cuối khóa (`FINAL_EXAM`):** Bắt buộc hoàn thành đủ 6/6 buổi mới được mở;
 *          nếu bị Proctoring gắn cờ (`FLAGGED` / `CONFIRMED_CHEAT`) thì tạm giữ `isPassed = false`
 *          chờ Giảng viên duyệt; nếu đạt sạch (`CLEAN` & `>= 70%`) tự động hoàn tất ghi danh
 *          và **cấp Chứng chỉ ký số HMAC-SHA256** (`certificates`) ngay trong Transaction ACID.
 *     3. **Giám sát Thi AI Proctoring 2 tầng:** Nhận sự kiện trình duyệt (tab switch, fullscreen)
 *        và chụp khung hình Webcam (`POST /assessments/:id/proctoring-snapshot`) gọi trực tiếp
 *        sang `apps/ai-service` (`POST /api/v1/ai/proctoring/analyze-frame`, MediaPipe/YuNet +
 *        SolvePnP + YOLOv8n + Gemini Vision) với ngưỡng rủi ro tích lũy `>= 60 -> FLAGGED`.
 *
 * LIÊN KẾT CHÉO (CROSS-LAYER):
 *   - Nhận gọi từ Frontend `apps/web/src/services/assessment.api.ts`:
 *     + `assessmentApi.getAssessmentForStudent()`   -> `GET  /api/v1/assessments/:assessmentId`
 *     + `assessmentApi.startAssessmentAttempt()`    -> `POST /api/v1/assessments/:assessmentId/start`
 *     + `assessmentApi.submitAssessmentAttempt()`   -> `POST /api/v1/assessments/:assessmentId/submit`
 *     + `assessmentApi.getAssessmentResult()`       -> `GET  /api/v1/assessments/:assessmentId/result(s)`
 *     + `assessmentApi.reportProctoringEvent()`     -> `POST /api/v1/assessments/:assessmentId/proctoring-events`
 *     + `assessmentApi.analyzeProctoringSnapshot()` -> `POST /api/v1/assessments/:assessmentId/proctoring-snapshot`
 *   - Đồng thời xuất hàm `gradeAndRecordAssessmentSubmission()` cho `learning.routes.ts` (`/sessions/:sessionId/quiz-submit`).
 *   - Đọc/Ghi bảng DB: `assessments`, `assessment_items`, `assessment_attempts`, `submission_answers`,
 *     `proctoring_events`, `student_skill_states`, `skills`, `session_progress`, `class_sessions`,
 *     `cohorts`, `enrollments`, `certificates`, `user_profiles`, `notifications`.
 *   - Gọi AI Service: `POST /api/v1/ai/proctoring/analyze-frame` (`apps/ai-service/src/api/routes/proctoring_ai.py`)
 *     kèm Fallback `FALLBACK_HEARTBEAT` (`NORMAL`) nếu AI Service tạm ngắt để không đánh oan thí sinh.
 * ============================================================================
 */
import { Router } from 'express';
import { eq, and, asc, desc, inArray } from 'drizzle-orm';
import { z } from 'zod';
import crypto from 'node:crypto';
import { db } from '../../db/index.js';
import {
  assessments,
  assessmentItems,
  assessmentAttempts,
  submissionAnswers,
  proctoringEvents,
  studentSkillStates,
  skills,
  sessionProgress,
  classSessions,
  cohorts,
  enrollments,
  certificates,
  userProfiles,
  notifications,
} from '../../db/schema/index.js';
import { requireAuth } from '../../middlewares/auth.js';
import { validate } from '../../middlewares/validate.js';
import { env } from '../../config/env.js';
import {
  resolveAssessment,
  normalizeMasteryScore,
  toDbMasteryScore,
} from '../../db/helpers.js';
import { computeProgressiveSkillMastery } from './skillMasteryModel.js';
import { aiServiceClient } from '../../integrations/aiService.client.js';
import {
  resolveDisplayableProctoringImageUrl,
  saveProctoringJpegBuffer,
  stripBase64ImagePrefix,
} from '../../integrations/proctoringStorage.service.js';
import {
  computeRequiredSessionsCount,
  DEFAULT_PROCTORING_RISK_WEIGHTS,
  getAcademicCompletionPolicy,
  type ProctoringRiskWeights,
} from '../../config/academicPolicy.js';
import { recordLearnerInteraction } from '../../integrations/courseRecommendation.service.js';
import {
  attributeReminderActedForStudent,
  recomputeAndPersistCohortEnrollmentRisk,
} from '../../integrations/learningAnalytics.service.js';

export const assessmentRouter = Router();

interface PromptConfigShape {
  number?: number;
  scenarioTag?: string;
  prompt?: string;
  question?: string;
  options?: string[];
  slideLabel?: string;
}

interface GradingConfigShape {
  correctIndex?: number;
  correct_option_id?: string;
  reviewTimestampLabel?: string;
  reviewJumpSec?: number;
  reviewSegmentRangeSec?: [number, number];
}

/** Quy đổi đáp án đúng từ `gradingConfig` (hỗ trợ cả chỉ số `correctIndex: 0..3` lẫn ký tự `correct_option_id: 'A'..'D'`). */
function resolveCorrectOptionIndex(gCfg: GradingConfigShape): number {
  if (typeof gCfg.correctIndex === 'number' && gCfg.correctIndex >= 0) {
    return gCfg.correctIndex;
  }
  if (typeof gCfg.correct_option_id === 'string') {
    const idx = ['A', 'B', 'C', 'D'].indexOf(gCfg.correct_option_id.trim().toUpperCase());
    if (idx >= 0) return idx;
  }
  return 0;
}

type NormalizedProctoringType =
  | 'NO_FACE'
  | 'MULTI_FACE'
  | 'FACE_MISMATCH'
  | 'AUDIO_SPEECH_DETECTED'
  | 'EARPHONE_DETECTED'
  | 'BOOK_DETECTED'
  | 'WINDOW_FOCUS_LOST'
  | 'TAB_HIDDEN'
  | 'FULLSCREEN_EXIT'
  | 'PHONE_DETECTED';

/**
 * Phân loại sự kiện giám sát thi (Proctoring) thành sự kiện lành tính (`benign: true`, 0 điểm rủi ro)
 * hoặc sự kiện vi phạm chuẩn hóa kèm trọng số điểm rủi ro (`FACE_MISMATCH: +50`, `PHONE_DETECTED: +45`,
 * `MULTI_FACE: +40`, `AUDIO_SPEECH_DETECTED: +20`, `TAB_HIDDEN: +20`, `FULLSCREEN_EXIT/NO_FACE: +15`, `WINDOW_FOCUS_LOST: +10`).
 */
export function classifyIncomingProctoringEvent(
  rawType: string,
  details?: Record<string, unknown>,
  customWeights: ProctoringRiskWeights = DEFAULT_PROCTORING_RISK_WEIGHTS
): { benign: true } | { benign: false; eventType: NormalizedProctoringType; riskDelta: number } {
  const upper = (rawType || '').trim().toUpperCase();

  // Benign heartbeat / camera ready / VLM-cleared false positive events must NEVER add risk!
  if (
    upper === 'CAMERA_NORMAL' ||
    upper === 'AUDIO_NORMAL' ||
    upper === 'BENIGN_OBJECT_CLEARED' ||
    upper === 'LOOK_AWAY_WARNING' ||
    upper === 'FACE_VERIFIED' ||
    upper === 'HEARTBEAT' ||
    upper === 'WEBCAM_READY'
  ) {
    return { benign: true };
  }

  const canonicalRisk: Record<NormalizedProctoringType, number> = {
    ...DEFAULT_PROCTORING_RISK_WEIGHTS,
    ...customWeights,
  };

  const emitOrBenign = (
    eventType: NormalizedProctoringType,
    overrideDelta?: number
  ): { benign: true } | { benign: false; eventType: NormalizedProctoringType; riskDelta: number } => {
    const delta = typeof overrideDelta === 'number' ? overrideDelta : canonicalRisk[eventType];
    if (!(delta > 0)) {
      return { benign: true };
    }
    return { benign: false, eventType, riskDelta: delta };
  };

  if (upper in canonicalRisk) {
    return emitOrBenign(upper as NormalizedProctoringType);
  }

  if (upper.includes('EARPHONE') || upper.includes('HEADSET') || upper.includes('HEADPHONE')) {
    return emitOrBenign('EARPHONE_DETECTED');
  }
  if (upper.includes('BOOK') || upper.includes('CHEAT_SHEET')) {
    return emitOrBenign('BOOK_DETECTED');
  }
  if (upper.includes('PHONE') || upper.includes('SECOND_SCREEN')) {
    const basePhone = canonicalRisk.PHONE_DETECTED;
    if (!(basePhone > 0)) return { benign: true };
    const delta = upper.includes('PHONE') ? basePhone : Math.min(basePhone, 20);
    return emitOrBenign('PHONE_DETECTED', delta);
  }
  if (upper.includes('MULTI_FACE') || (details?.faceCount && Number(details.faceCount) > 1)) {
    return emitOrBenign('MULTI_FACE');
  }
  if (upper.includes('MISMATCH')) {
    return emitOrBenign('FACE_MISMATCH');
  }
  if (upper.includes('LOOK_AWAY') || upper.includes('GAZE') || upper.includes('NO_FACE')) {
    return emitOrBenign('NO_FACE');
  }
  if (upper.includes('FULLSCREEN')) {
    return emitOrBenign('FULLSCREEN_EXIT');
  }

  return emitOrBenign('TAB_HIDDEN');
}

/**
 * Kiểm tra quyền truy cập bài kiểm tra theo vai trò (`ADMIN`, `INSTRUCTOR` đúng lớp, `STUDENT` đã ghi danh)
 * và tính cờ `allCohortSessionsCompleted` (học viên đã hoàn thành đủ tất cả các buổi học hay chưa).
 */
export async function verifyAssessmentAccess(params: {
  assessment: typeof assessments.$inferSelect;
  userId: number;
  userRole: string;
}) {
  const { assessment, userId, userRole } = params;
  const policy = await getAcademicCompletionPolicy();

  if (userRole === 'ADMIN') {
    return {
      enrollment: undefined,
      allCohortSessionsCompleted: true,
      completedSessionsCount: 0,
      requiredSessionsCount: 0,
      totalCohortSessionsCount: 0,
      policy,
    };
  }

  if (userRole === 'INSTRUCTOR') {
    const [cohort] = await db
      .select()
      .from(cohorts)
      .where(eq(cohorts.id, assessment.cohortId))
      .limit(1);
    if (!cohort || cohort.instructorId !== userId) {
      throw Object.assign(
        new Error('Bạn không phụ trách giảng dạy đợt học của bài kiểm tra này'),
        { statusCode: 403, code: 'FORBIDDEN_NOT_COHORT_INSTRUCTOR' }
      );
    }
    return {
      enrollment: undefined,
      allCohortSessionsCompleted: true,
      completedSessionsCount: 0,
      requiredSessionsCount: 0,
      totalCohortSessionsCount: 0,
      policy,
    };
  }

  const [enrollment] = await db
    .select()
    .from(enrollments)
    .where(
      and(
        eq(enrollments.accountId, userId),
        eq(enrollments.cohortId, assessment.cohortId),
        inArray(enrollments.status, ['ACTIVE', 'COMPLETED'])
      )
    )
    .limit(1);

  if (!enrollment) {
    throw Object.assign(
      new Error('Bạn cần ghi danh vào đợt học này trước khi thực hiện bài kiểm tra.'),
      { statusCode: 403, code: 'FORBIDDEN_NOT_ENROLLED' }
    );
  }

  const cohortSessionRows = await db
    .select({ id: classSessions.id })
    .from(classSessions)
    .where(eq(classSessions.cohortId, assessment.cohortId));

  const totalCohortSessionsCount = cohortSessionRows.length;
  const requiredSessionsCount = computeRequiredSessionsCount(
    totalCohortSessionsCount,
    policy.requiredSessionCompletionPct
  );
  let completedSessionsCount = 0;
  let allCohortSessionsCompleted = true;
  if (totalCohortSessionsCount > 0) {
    const progressRows = await db
      .select()
      .from(sessionProgress)
      .where(
        and(
          eq(sessionProgress.accountId, userId),
          inArray(
            sessionProgress.sessionId,
            cohortSessionRows.map((s) => s.id)
          )
        )
      );
    const completedSet = new Set(
      progressRows.filter((p) => p.isCompleted).map((p) => p.sessionId)
    );
    completedSessionsCount = cohortSessionRows.filter((s) => completedSet.has(s.id)).length;
    allCohortSessionsCompleted = completedSessionsCount >= requiredSessionsCount;
  }

  return {
    enrollment,
    allCohortSessionsCompleted,
    completedSessionsCount,
    requiredSessionsCount,
    totalCohortSessionsCount,
    policy,
  };
}

/**
 * Tìm lượt làm bài đang mở (`submittedAt === null`) hoặc tự khởi tạo lượt mới (`attemptNumber + 1`)
 * với trạng thái ban đầu `integrityStatus = 'CLEAN'` và `totalRiskScore = 0`.
 * Đảm bảo sự kiện Proctoring luôn có `attemptId` gắn vào, không bao giờ bị thất lạc.
 */
export async function getOrCreateOpenAttempt(params: {
  assessment: typeof assessments.$inferSelect;
  accountId: number;
}) {
  const { assessment, accountId } = params;
  const existingAttempts = await db
    .select()
    .from(assessmentAttempts)
    .where(
      and(
        eq(assessmentAttempts.assessmentId, assessment.id),
        eq(assessmentAttempts.accountId, accountId)
      )
    )
    .orderBy(desc(assessmentAttempts.startedAt));

  const openAttempt = existingAttempts.find((a) => a.submittedAt === null);
  if (openAttempt) return openAttempt;

  const now = new Date();
  const policy = await getAcademicCompletionPolicy();
  const durationMin =
    assessment.durationMinutes ||
    (assessment.purpose === 'FINAL_EXAM'
      ? policy.defaultFinalExamDurationMinutes
      : policy.defaultSessionQuizDurationMinutes);
  const expiresAt = new Date(now.getTime() + durationMin * 60 * 1000);
  const nextAttemptNumber = existingAttempts.length + 1;

  const [created] = await db
    .insert(assessmentAttempts)
    .values({
      assessmentId: assessment.id,
      accountId,
      attemptNumber: nextAttemptNumber,
      startedAt: now,
      expiresAt,
      submittedAt: null,
      totalRiskScore: '0.00',
      integrityStatus: 'CLEAN',
    })
    .returning();

  return created!;
}

/**
 * Bộ máy chấm bài và ghi nhận kết quả thống nhất cho CẢ Quiz buổi học (`/sessions/:sessionId/quiz-submit`)
 * LẪN Bài kiểm tra / Kỳ thi cuối khóa (`/assessments/:id/submit`).
 *
 * - **Quy trình từng bước (ACID Transaction):**
 *   1. Kiểm tra quyền truy cập, chặn nộp đề `DRAFT`, chặn thi lại `FINAL_EXAM` đã đậu hoặc chưa đủ 6/6 buổi, kiểm giới hạn `maxAttempts`.
 *   2. Chấm từng câu hỏi trắc nghiệm, tổng hợp `scorePercent` và danh sách câu sai kèm gợi ý ôn lại theo mốc video (`wrongItems`).
 *   3. Kiểm tra quy tắc liêm chính Proctoring (`FLAGGED` / `CONFIRMED_CHEAT` khóa `isPassed = false`) và ngưỡng đạt (`>= passScorePct`, mặc định 70%).
 *   4. Trong **Transaction ACID**: lưu `assessment_attempts` & `submission_answers` -> cập nhật **Elo-IRT 2PL** (`student_skill_states`)
 *      -> nếu là Quiz buổi & đạt >= 70% thì đánh dấu hoàn thành buổi (`session_progress.is_completed = true`)
 *      -> nếu là `FINAL_EXAM` & đạt sạch thì hoàn tất `enrollments` và **ký cấp Chứng chỉ HMAC-SHA256** (`certificates` + `notifications`).
 * - **Đọc/Ghi DB:** `assessment_items`, `skills`, `assessment_attempts`, `submission_answers`, `student_skill_states`,
 *   `session_progress`, `class_sessions`, `enrollments`, `certificates`, `notifications`, `user_profiles`.
 *
 * Unified assessment grading engine used by BOTH `/assessments/:id/submit`
 * and `/sessions/:sessionId/quiz-submit`.
 */
export async function gradeAndRecordAssessmentSubmission(params: {
  assessment: typeof assessments.$inferSelect;
  accountId: number;
  userRole: string;
  rawAnswers: unknown;
}) {
  const { assessment, accountId, userRole, rawAnswers } = params;
  const isFinalExam = assessment.purpose === 'FINAL_EXAM';

  // Bước 1: Kiểm tra phân quyền, chặn nộp đề Nháp và xác minh điều kiện tiên quyết theo Quy chế Đào tạo động
  const {
    enrollment,
    allCohortSessionsCompleted,
    completedSessionsCount,
    requiredSessionsCount,
    totalCohortSessionsCount,
    policy,
  } = await verifyAssessmentAccess({
    assessment,
    userId: accountId,
    userRole,
  });

  if (assessment.status === 'DRAFT' && userRole === 'STUDENT') {
    throw Object.assign(
      new Error('Đề kiểm tra này đang ở trạng thái Nháp, chưa mở nộp bài.'),
      { statusCode: 403, code: 'ASSESSMENT_DRAFT_LOCKED' }
    );
  }

  if (isFinalExam && userRole === 'STUDENT') {
    if (enrollment?.finalExamPassed) {
      throw Object.assign(
        new Error(
          'Bạn đã vượt qua Kỳ Thi Cuối Khóa này. Hệ thống đã khóa làm lại để bảo toàn kết quả cấp chứng chỉ.'
        ),
        { statusCode: 409, code: 'FINAL_EXAM_ALREADY_PASSED' }
      );
    }
    if (!allCohortSessionsCompleted) {
      throw Object.assign(
        new Error(
          `Bạn cần hoàn thành tối thiểu ${requiredSessionsCount}/${totalCohortSessionsCount} buổi học (hiện đạt ${completedSessionsCount} buổi) trước khi nộp bài Thi cuối khóa.`
        ),
        { statusCode: 403, code: 'FINAL_EXAM_PREREQUISITES_INCOMPLETE' }
      );
    }
  }

  // Bước 2: Tải song song bộ câu hỏi, danh mục kỹ năng, lịch sử lượt làm bài trước và danh sách buổi học của lớp
  const [items, allSkills, priorAttempts, cohortSessions] = await Promise.all([
    db
      .select()
      .from(assessmentItems)
      .where(eq(assessmentItems.assessmentId, assessment.id))
      .orderBy(asc(assessmentItems.itemOrder)),
    db.select().from(skills),
    db
      .select()
      .from(assessmentAttempts)
      .where(
        and(
          eq(assessmentAttempts.assessmentId, assessment.id),
          eq(assessmentAttempts.accountId, accountId)
        )
      )
      .orderBy(desc(assessmentAttempts.startedAt)),
    db
      .select()
      .from(classSessions)
      .where(eq(classSessions.cohortId, assessment.cohortId)),
  ]);

  const totalSessionsInCohort = cohortSessions.length || 6;
  const currentSessionOrder = assessment.sessionId
    ? cohortSessions.find((s) => s.id === assessment.sessionId)?.sessionOrder ?? 1
    : null;

  // Kiểm tra ngưỡng xem Video tối thiểu (nếu Quản trị viên bật `minVideoWatchPct > 0` cho Quiz buổi học)
  if (!isFinalExam && assessment.sessionId && userRole === 'STUDENT' && policy.minVideoWatchPct > 0) {
    const targetSession = cohortSessions.find((s) => s.id === assessment.sessionId);
    if (targetSession && targetSession.status === 'REPLAY_READY' && (targetSession.durationSeconds ?? 0) > 0) {
      const [sessProg] = await db
        .select()
        .from(sessionProgress)
        .where(
          and(
            eq(sessionProgress.accountId, accountId),
            eq(sessionProgress.sessionId, assessment.sessionId)
          )
        )
        .limit(1);
      if (!sessProg?.isCompleted) {
        const watchedPct = Math.round(
          ((sessProg?.maxWatchedSec ?? 0) / Math.max(1, targetSession.durationSeconds ?? 1)) * 100
        );
        if (watchedPct < policy.minVideoWatchPct) {
          throw Object.assign(
            new Error(
              `Theo quy chế đào tạo, bạn cần xem tối thiểu ${policy.minVideoWatchPct}% thời lượng video bài giảng (hiện đạt ${watchedPct}%) trước khi nộp bài kiểm tra cuối buổi.`
            ),
            { statusCode: 403, code: 'VIDEO_WATCH_THRESHOLD_INCOMPLETE' }
          );
        }
      }
    }
  }

  // Enforce maxAttempts on submitted non-retake-cleared attempts
  const effectiveMaxAttempts = assessment.maxAttempts ?? policy.finalExamMaxAttempts;
  const submittedCount = priorAttempts.filter(
    (a) => a.submittedAt !== null && a.integrityStatus !== 'CONFIRMED_CHEAT'
  ).length;
  if (
    userRole === 'STUDENT' &&
    effectiveMaxAttempts > 0 &&
    submittedCount >= effectiveMaxAttempts &&
    !priorAttempts.some((a) => a.isPassed)
  ) {
    // Allow session quizzes to be retaken until passed, enforce strict cap on FINAL_EXAM
    if (isFinalExam) {
      throw Object.assign(
        new Error(
          `Bạn đã sử dụng hết tối đa ${effectiveMaxAttempts} lượt thi cuối khóa cho phép.`
        ),
        { statusCode: 409, code: 'MAX_ATTEMPTS_EXCEEDED' }
      );
    }
  }

  const skillMap = new Map(allSkills.map((s) => [s.id, s]));

  let totalScore = 0;
  let maxPossibleScore = 0;
  let correctCount = 0;
  const selectedAnswersRecord: Record<number, number> = {};
  const selectedIndices: number[] = [];

  const gradedAnswers: Array<{
    itemId: number;
    skillId: number;
    itemOrder: number;
    hasScenarioTag: boolean;
    selectedIndex: number;
    correctIndex: number;
    isCorrect: boolean;
    pointsEarned: number;
    maxPoints: number;
    explanationMd: string | null;
  }> = [];

  const wrongItems: Array<{
    id: string;
    number: number;
    skillId: number;
    skillName: string;
    prompt: string;
    options: string[];
    chosenIndex: number;
    chosenOptionText: string;
    correctIndex: number;
    correctOptionText: string;
    explanation: string;
    reviewTimestampLabel: string;
    reviewJumpSec: number;
    reviewSegmentRangeSec: [number, number];
    slideLabel: string;
  }> = [];

  // Bước 3: Chấm điểm từng câu hỏi (hỗ trợ nhiều định dạng payload đáp án) và trích xuất danh sách câu làm sai để ôn tập theo mốc giây
  items.forEach((item, idx) => {
    const maxPts = Number(item.points) || 1;
    maxPossibleScore += maxPts;

    const pCfg = (item.promptConfig || {}) as PromptConfigShape;
    const gCfg = (item.gradingConfig || {}) as GradingConfigShape;
    const qNumber = pCfg.number ?? item.itemOrder ?? idx + 1;
    const correctIdx = resolveCorrectOptionIndex(gCfg);
    const options = Array.isArray(pCfg.options) ? pCfg.options : [];
    const sk = skillMap.get(item.skillId);

    let chosenIndex = -1;
    if (Array.isArray(rawAnswers)) {
      const firstElem = rawAnswers[0];
      if (typeof firstElem === 'number') {
        chosenIndex = typeof rawAnswers[idx] === 'number' ? (rawAnswers[idx] as number) : -1;
      } else {
        const objArr = rawAnswers as Array<Record<string, unknown>>;
        const userAns =
          objArr.find(
            (a) =>
              (a.itemId !== undefined && String(a.itemId) === String(item.id)) ||
              a.questionNumber === qNumber ||
              a.itemOrder === qNumber
          ) || objArr[idx];
        if (userAns) {
          if (typeof userAns.selectedIndex === 'number') chosenIndex = userAns.selectedIndex;
          else if (typeof userAns.selectedIdx === 'number') chosenIndex = userAns.selectedIdx;
          else if (typeof userAns.chosenIndex === 'number') chosenIndex = userAns.chosenIndex;
          else if (typeof userAns.selectedOptionId === 'string') {
            chosenIndex = ['A', 'B', 'C', 'D'].indexOf(
              userAns.selectedOptionId.trim().toUpperCase()
            );
          }
        }
      }
    } else if (rawAnswers && typeof rawAnswers === 'object') {
      const recordAns = rawAnswers as Record<string, number | string>;
      const val =
        recordAns[String(item.id)] ??
        recordAns[String(qNumber)] ??
        recordAns[String(idx)];
      if (typeof val === 'number') {
        chosenIndex = val;
      } else if (typeof val === 'string') {
        const letterIdx = ['A', 'B', 'C', 'D'].indexOf(val.trim().toUpperCase());
        chosenIndex = letterIdx >= 0 ? letterIdx : Number(val);
      }
    }

    if (Number.isNaN(chosenIndex)) chosenIndex = -1;

    selectedAnswersRecord[qNumber] = chosenIndex;
    selectedIndices.push(chosenIndex);

    const isCorrect = chosenIndex === correctIdx;
    const pointsEarned = isCorrect ? maxPts : 0;

    if (isCorrect) {
      totalScore += pointsEarned;
      correctCount += 1;
    } else {
      const jumpSec = gCfg.reviewJumpSec ?? 180;
      wrongItems.push({
        id: String(item.id),
        number: qNumber,
        skillId: item.skillId,
        skillName: sk?.name || '',
        prompt: pCfg.prompt || pCfg.question || '',
        options,
        chosenIndex,
        chosenOptionText:
          chosenIndex >= 0 && options[chosenIndex]
            ? options[chosenIndex]!
            : 'Chưa chọn đáp án',
        correctIndex: correctIdx,
        correctOptionText: options[correctIdx] || '',
        explanation: item.explanationMd || '',
        reviewTimestampLabel: gCfg.reviewTimestampLabel || '03:00 — 04:00',
        reviewJumpSec: jumpSec,
        reviewSegmentRangeSec: gCfg.reviewSegmentRangeSec || [jumpSec, jumpSec + 60],
        slideLabel: pCfg.slideLabel || '',
      });
    }

    gradedAnswers.push({
      itemId: item.id,
      skillId: item.skillId,
      itemOrder: qNumber,
      hasScenarioTag: Boolean(pCfg.scenarioTag),
      selectedIndex: chosenIndex,
      correctIndex: correctIdx,
      isCorrect,
      pointsEarned,
      maxPoints: maxPts,
      explanationMd: item.explanationMd,
    });
  });

  const scorePercent =
    maxPossibleScore > 0 ? Math.round((totalScore / maxPossibleScore) * 100) : 0;
  const scoreOutOf10 = Number((scorePercent / 10).toFixed(1));
  const now = new Date();

  const openAttempt = priorAttempts.find((a) => a.submittedAt === null);
  const effectiveIntegrityStatus = openAttempt?.integrityStatus ?? 'CLEAN';
  const effectiveRiskScore = openAttempt?.totalRiskScore ?? '0.00';

  // Bước 4: Áp dụng quy tắc đạt (>= passScorePct, mặc định 70%) và khóa tạm `isPassed = false` nếu bài thi bị Proctoring gắn cờ
  // If proctoring flagged the exam (`FLAGGED` or `CONFIRMED_CHEAT`), hold `isPassed = false` pending instructor review!
  const effectivePassScorePct =
    assessment.passScorePct ??
    (isFinalExam ? policy.finalExamPassPct : policy.sessionQuizPassPct);
  const isIntegrityBlocked =
    isFinalExam &&
    (effectiveIntegrityStatus === 'FLAGGED' || effectiveIntegrityStatus === 'CONFIRMED_CHEAT');
  const isPassed = !isIntegrityBlocked && scorePercent >= effectivePassScorePct;

  let issuedCertificateCode: string | undefined;
  const bonusInterviewCreditsAdded = 0;
  let updatedInterviewCredits: number | undefined;

  const updatedSkills: Array<{
    skillId: string;
    code: string;
    name: string;
    skillName: string;
    previousScore: number;
    newScore: number;
    delta: string;
  }> = [];

  // Bước 5: Ghi kết quả nguyên tử trong Transaction ACID (Attempt -> Answers -> Elo-IRT Skill -> Hoàn thành buổi -> Cấp Chứng chỉ HMAC)
  const attempt = await db.transaction(async (tx) => {
    let savedAttempt: typeof assessmentAttempts.$inferSelect;

    if (openAttempt) {
      const [updatedAtt] = await tx
        .update(assessmentAttempts)
        .set({
          submittedAt: now,
          gradingCompletedAt: now,
          totalScore: totalScore.toFixed(2),
          maxPossibleScore: maxPossibleScore.toFixed(2),
          scorePct: scorePercent.toFixed(2),
          isPassed,
          remedialRecommendations: wrongItems,
          totalRiskScore: effectiveRiskScore,
          integrityStatus: effectiveIntegrityStatus,
        })
        .where(eq(assessmentAttempts.id, openAttempt.id))
        .returning();
      savedAttempt = updatedAtt!;

      await tx
        .delete(submissionAnswers)
        .where(eq(submissionAnswers.attemptId, savedAttempt.id));
    } else {
      const [newAttempt] = await tx
        .insert(assessmentAttempts)
        .values({
          assessmentId: assessment.id,
          accountId,
          attemptNumber: priorAttempts.length + 1,
          startedAt: now,
          submittedAt: now,
          gradingCompletedAt: now,
          totalScore: totalScore.toFixed(2),
          maxPossibleScore: maxPossibleScore.toFixed(2),
          scorePct: scorePercent.toFixed(2),
          isPassed,
          remedialRecommendations: wrongItems,
          totalRiskScore: effectiveRiskScore,
          integrityStatus: effectiveIntegrityStatus,
        })
        .returning();
      savedAttempt = newAttempt!;
    }

    if (gradedAnswers.length > 0) {
      await tx.insert(submissionAnswers).values(
        gradedAnswers.map((ans) => ({
          attemptId: savedAttempt.id,
          itemId: ans.itemId,
          responseData: { selectedIndex: ans.selectedIndex },
          gradingStatus: 'AUTO_GRADED' as const,
          autoScore: ans.pointsEarned.toFixed(2),
          finalScore: ans.pointsEarned.toFixed(2),
          isCorrect: ans.isCorrect,
          feedbackMd: ans.explanationMd,
          gradedAt: now,
        }))
      );
    }

    // Bước 5.1: Cập nhật điểm thành thạo từng kỹ năng bằng mô hình Elo-IRT 2PL (`computeProgressiveSkillMastery`)
    const uniqueSkillIds = [...new Set(gradedAnswers.map((a) => a.skillId))];
    for (const skId of uniqueSkillIds) {
      const skItems = gradedAnswers.filter((a) => a.skillId === skId);
      const sk = skillMap.get(skId);

      const [existingState] = await tx
        .select()
        .from(studentSkillStates)
        .where(
          and(
            eq(studentSkillStates.accountId, accountId),
            eq(studentSkillStates.skillId, skId)
          )
        )
        .limit(1);

      const priorNormalized = existingState
        ? normalizeMasteryScore(existingState.masteryScore)
        : null;

      const masteryUpdate = computeProgressiveSkillMastery({
        previousScore: priorNormalized,
        previousEvidenceCount: existingState?.evidenceCount ?? 0,
        sessionOrder: currentSessionOrder,
        totalSessionsInCohort,
        isFinalExam,
        attemptPassed: isPassed,
        hasPassedCohortFinalExam: Boolean(enrollment?.finalExamPassed),
        items: skItems.map((ans) => ({
          isCorrect: ans.isCorrect,
          points: ans.maxPoints,
          itemOrder: ans.itemOrder,
          totalItems: gradedAnswers.length,
          hasScenarioTag: ans.hasScenarioTag,
        })),
      });

      const prevScore = masteryUpdate.previousScore;
      const newScore = masteryUpdate.newScore;
      const diff = masteryUpdate.delta;

      await tx
        .insert(studentSkillStates)
        .values({
          accountId,
          skillId: skId,
          masteryScore: toDbMasteryScore(newScore),
          evidenceCount: masteryUpdate.updatedEvidenceCount,
          trend: Number(diff.toFixed(2)),
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [studentSkillStates.accountId, studentSkillStates.skillId],
          set: {
            masteryScore: toDbMasteryScore(newScore),
            evidenceCount: masteryUpdate.updatedEvidenceCount,
            trend: Number(diff.toFixed(2)),
            updatedAt: now,
          },
        });

      updatedSkills.push({
        skillId: String(skId),
        code: sk?.code || String(skId),
        name: sk?.name || '',
        skillName: sk?.name || '',
        previousScore: prevScore,
        newScore,
        delta: diff >= 0 ? `+${diff} điểm` : `${diff} điểm`,
      });
    }

    // Bước 5.2: Quy tắc hoàn thành buổi (>= 70%) — tự động đánh dấu `session_progress.is_completed = true` khi đạt Quiz buổi
    if (assessment.sessionId && isPassed) {
      await tx
        .insert(sessionProgress)
        .values({
          accountId,
          sessionId: assessment.sessionId,
          lastPositionSec: 0,
          maxWatchedSec: 0,
          isCompleted: true,
          completedAt: now,
          lastActivityAt: now,
        })
        .onConflictDoUpdate({
          target: [sessionProgress.accountId, sessionProgress.sessionId],
          set: {
            isCompleted: true,
            completedAt: now,
            lastActivityAt: now,
          },
        });
    }

    // Bước 5.3: Tự động tốt nghiệp & cấp Chứng chỉ ký số HMAC-SHA256 khi học viên vượt qua Kỳ thi cuối khóa sạch gian lận
    if (isFinalExam && isPassed && enrollment) {
      await tx
        .update(enrollments)
        .set({
          finalExamPassed: true,
          status: 'COMPLETED',
          completedAt: now,
        })
        .where(eq(enrollments.id, enrollment.id));

      const [existingCert] = await tx
        .select()
        .from(certificates)
        .where(eq(certificates.enrollmentId, enrollment.id))
        .limit(1);

      if (existingCert && !existingCert.revokedAt) {
        issuedCertificateCode = existingCert.certificateCode;
      } else if (policy.autoIssueCertificate) {
        const certCode =
          existingCert?.certificateCode ||
          `3T-CERT-${now.getFullYear()}-${enrollment.id}-${accountId}`;
        const hmacSig = crypto
          .createHmac('sha256', env.HMAC_CERTIFICATE_SECRET)
          .update(`${enrollment.id}:${accountId}:${certCode}`)
          .digest('hex');

        if (existingCert) {
          await tx
            .update(certificates)
            .set({
              hmacSignature: hmacSig,
              issuedAt: now,
              revokedAt: null,
              revokeReason: null,
            })
            .where(eq(certificates.id, existingCert.id));
        } else {
          await tx.insert(certificates).values({
            enrollmentId: enrollment.id,
            accountId,
            certificateCode: certCode,
            hmacSignature: hmacSig,
            issuedAt: now,
          });
        }
        issuedCertificateCode = certCode;

        await tx.insert(notifications).values({
          recipientId: accountId,
          type: 'CERTIFICATE_ISSUED',
          title: 'Chúc mừng bạn đã nhận Chứng chỉ tốt nghiệp!',
          body: `Hệ thống đã cấp chứng chỉ số ${certCode} xác thực chữ ký HMAC-SHA256.`,
          metadata: { certificateCode: certCode, cohortId: assessment.cohortId },
        });
      }
    }

    const [prof] = await tx
      .select({ interviewCredits: userProfiles.interviewCredits })
      .from(userProfiles)
      .where(eq(userProfiles.accountId, accountId))
      .limit(1);
    updatedInterviewCredits = prof?.interviewCredits ?? 0;

    return savedAttempt;
  });

  if (userRole === 'STUDENT') {
    void recordLearnerInteraction({
      accountId,
      interactionType: 'QUIZ_ATTEMPT_SUBMIT',
      cohortId: assessment.cohortId,
      sessionId: assessment.sessionId ?? null,
      weight: isPassed ? 2.0 : 1.5,
      metadata: {
        assessmentId: assessment.id,
        attemptId: attempt.id,
        scorePercent,
        isPassed,
        isFinalExam,
      },
    }).catch(() => undefined);

    void attributeReminderActedForStudent({
      accountId,
      cohortId: assessment.cohortId,
      sessionId: assessment.sessionId ?? undefined,
      triggerSource: 'QUIZ_SUBMIT_48H',
    }).catch(() => undefined);

    void recomputeAndPersistCohortEnrollmentRisk({
      accountId,
      cohortId: assessment.cohortId,
    }).catch(() => undefined);
  }

  const submission = {
    attemptId: String(attempt.id),
    assessmentId: String(assessment.id),
    title: assessment.title,
    isFinalExam,
    submittedAt: (attempt.submittedAt || now).toLocaleString('vi-VN'),
    totalQuestions: items.length,
    correctCount,
    totalScore,
    maxPossibleScore,
    scoreOutOf10,
    scorePercent,
    scorePct: scorePercent,
    passed: isPassed,
    isPassed,
    selectedAnswers: selectedAnswersRecord,
    selectedIndices,
    integrityStatus: attempt.integrityStatus,
    wrongItems,
    remedialRecommendations: wrongItems,
    updatedSkills,
  };

  return {
    ...submission,
    submission,
    gradedAnswers,
    sessionMarkedCompleted: Boolean(assessment.sessionId && isPassed),
    isRetakeLocked: Boolean(isFinalExam && isPassed),
    certificateIssuedCode: issuedCertificateCode,
    issuedCertificateCode,
    bonusInterviewCreditsAdded,
    updatedInterviewCredits,
  };
}

/**
 * Route `GET /api/v1/assessments/:assessmentId` — Tải đề kiểm tra / đề thi cuối khóa đã lọc bỏ đáp án cho học viên.
 *
 * - **Bảo mật:** Tuyệt đối loại bỏ `correctIndex` và `explanationMd` khỏi payload trả về trước khi nộp bài;
 *   chặn đề `DRAFT` và chặn vào Thi cuối khóa nếu chưa hoàn thành đủ 6/6 buổi.
 * - **Liên kết luồng (Cross-layer):**
 *   + Frontend gọi từ: `assessmentApi.getAssessmentForStudent(assessmentId)` (`apps/web/src/services/assessment.api.ts`).
 *   + Đọc/Ghi DB: `assessments`, `assessment_items`, `skills`, `assessment_attempts`, `enrollments`, `class_sessions`, `session_progress`.
 */
// 4.1 GET /assessments/:assessmentId
assessmentRouter.get('/assessments/:assessmentId', requireAuth, async (req, res, next) => {
  try {
    const assessment = await resolveAssessment(req.params.assessmentId);
    if (!assessment) {
      res.status(404).json({
        success: false,
        status: 404,
        code: 'ASSESSMENT_NOT_FOUND',
        message: 'Không tìm thấy bài kiểm tra',
        error: {
          code: 'ASSESSMENT_NOT_FOUND',
          message: 'Không tìm thấy bài kiểm tra',
        },
      });
      return;
    }

    if (assessment.status === 'DRAFT' && req.user!.role === 'STUDENT') {
      const message =
        'Đề kiểm tra này đang được Giảng viên biên soạn (Nháp), chưa công bố cho học viên.';
      res.status(403).json({
        success: false,
        status: 403,
        code: 'ASSESSMENT_DRAFT_LOCKED',
        message,
        error: {
          code: 'ASSESSMENT_DRAFT_LOCKED',
          message,
        },
      });
      return;
    }

    // Bước 1: Kiểm tra phân quyền, chặn nộp đề Nháp và xác minh điều kiện tiên quyết của Kỳ thi cuối khóa (6/6 buổi)
  const { enrollment, allCohortSessionsCompleted } = await verifyAssessmentAccess({
      assessment,
      userId: req.user!.id,
      userRole: req.user!.role,
    });

    const isFinalExam = assessment.purpose === 'FINAL_EXAM';
    if (isFinalExam && req.user!.role === 'STUDENT' && !allCohortSessionsCompleted) {
      const message =
        'Bạn cần hoàn thành đầy đủ 6/6 buổi học của đợt học trước khi vào phòng Thi cuối khóa.';
      res.status(403).json({
        success: false,
        status: 403,
        code: 'FINAL_EXAM_PREREQUISITES_INCOMPLETE',
        message,
        error: {
          code: 'FINAL_EXAM_PREREQUISITES_INCOMPLETE',
          message,
        },
      });
      return;
    }

    const [items, allSkills, myAttempts, [myProfile]] = await Promise.all([
      db
        .select()
        .from(assessmentItems)
        .where(eq(assessmentItems.assessmentId, assessment.id))
        .orderBy(asc(assessmentItems.itemOrder)),
      db.select().from(skills),
      db
        .select()
        .from(assessmentAttempts)
        .where(
          and(
            eq(assessmentAttempts.assessmentId, assessment.id),
            eq(assessmentAttempts.accountId, req.user!.id)
          )
        )
        .orderBy(desc(assessmentAttempts.startedAt)),
      db
        .select({
          faceReferenceR2Key: userProfiles.faceReferenceR2Key,
          faceEmbedding: userProfiles.faceEmbedding,
        })
        .from(userProfiles)
        .where(eq(userProfiles.accountId, req.user!.id))
        .limit(1),
    ]);

    const skillMap = new Map(allSkills.map((s) => [s.id, s]));
    const submittedAttempts = myAttempts.filter((a) => a.submittedAt !== null);
    const hasPassedAttempt = submittedAttempts.some((att) => Boolean(att.isPassed));
    const hasPassedFinalExam = Boolean(
      isFinalExam && (enrollment?.finalExamPassed || hasPassedAttempt)
    );
    const isRetakeLocked = Boolean(isFinalExam && hasPassedFinalExam);

    let activeAttemptId: string | undefined;
    if (req.user!.role === 'STUDENT' && !isRetakeLocked) {
      const openAttempt = await getOrCreateOpenAttempt({
        assessment,
        accountId: req.user!.id,
      });
      activeAttemptId = String(openAttempt.id);
    }

    // NEVER expose correctIndex or explanationMd before submission!
    const sanitizedPromptConfig = items.map((item, idx) => {
      const pCfg = (item.promptConfig || {}) as PromptConfigShape;
      const sk = skillMap.get(item.skillId);
      const number = pCfg.number ?? item.itemOrder ?? idx + 1;
      const prompt = pCfg.prompt || pCfg.question || '';
      const options = Array.isArray(pCfg.options) ? pCfg.options : [];
      const slideLabel = pCfg.slideLabel || '';
      const scenarioTag =
        pCfg.scenarioTag || (isFinalExam ? 'Tình huống thực chiến' : 'Câu hỏi củng cố');

      return {
        id: String(item.id),
        number,
        itemOrder: item.itemOrder,
        itemType: item.itemType,
        skillId: item.skillId,
        skillCode: sk?.code || String(item.skillId),
        skillName: sk?.name || '',
        scenarioTag,
        points: Number(item.points),
        prompt,
        options,
        slideLabel,
        promptConfig: {
          number,
          scenarioTag,
          prompt,
          options,
          slideLabel,
        },
      };
    });

    const timeLimitMinutes = assessment.durationMinutes || (isFinalExam ? 45 : 15);

    res.json({
      id: String(assessment.id),
      assessmentId: String(assessment.id),
      activeAttemptId,
      cohortId: String(assessment.cohortId),
      sessionId: assessment.sessionId ? String(assessment.sessionId) : undefined,
      purpose: assessment.purpose,
      isFinalExam,
      title: assessment.title,
      instructionsMd: assessment.instructionsMd,
      durationMinutes: timeLimitMinutes,
      timeLimitMinutes,
      questionCount: sanitizedPromptConfig.length,
      passScorePct: assessment.passScorePct,
      maxAttempts: assessment.maxAttempts,
      attemptsUsed: submittedAttempts.length,
      proctoringConfig: assessment.proctoringConfig,
      status: assessment.status,
      hasPassedFinalExam,
      isRetakeLocked,
      proctoringIdentity: {
        requiresFaceEnrollment: isFinalExam,
        hasReferenceFace: Boolean(
          Array.isArray(myProfile?.faceEmbedding) && myProfile.faceEmbedding.length === 512
        ),
        faceReferenceUrl: resolveDisplayableProctoringImageUrl(myProfile?.faceReferenceR2Key),
      },
      promptConfig: sanitizedPromptConfig,
      items: sanitizedPromptConfig,
      questions: sanitizedPromptConfig,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * Route `POST /api/v1/assessments/:assessmentId/start` — Bắt đầu hoặc tiếp tục lượt làm bài đang mở (tính giờ đếm ngược `expiresAt`).
 *
 * - **Liên kết luồng (Cross-layer):**
 *   + Frontend gọi từ: `assessmentApi.startAssessmentAttempt(assessmentId)` (`apps/web/src/services/assessment.api.ts`).
 *   + Đọc/Ghi DB: `assessments`, `assessment_attempts`, `enrollments`, `class_sessions`, `session_progress`.
 */
// 4.1B POST /assessments/:assessmentId/start — Explicitly start or resume an assessment attempt
assessmentRouter.post('/assessments/:assessmentId/start', requireAuth, async (req, res, next) => {
  try {
    const assessment = await resolveAssessment(req.params.assessmentId);
    if (!assessment) {
      res.status(404).json({
        success: false,
        status: 404,
        code: 'ASSESSMENT_NOT_FOUND',
        message: 'Không tìm thấy bài kiểm tra',
      });
      return;
    }

    // Bước 1: Kiểm tra phân quyền, chặn nộp đề Nháp và xác minh điều kiện tiên quyết của Kỳ thi cuối khóa (6/6 buổi)
    const {
      enrollment,
      allCohortSessionsCompleted,
      completedSessionsCount,
      requiredSessionsCount,
      totalCohortSessionsCount,
    } = await verifyAssessmentAccess({
      assessment,
      userId: req.user!.id,
      userRole: req.user!.role,
    });

    if (assessment.purpose === 'FINAL_EXAM' && req.user!.role === 'STUDENT') {
      if (enrollment?.finalExamPassed) {
        res.status(409).json({
          success: false,
          status: 409,
          code: 'FINAL_EXAM_ALREADY_PASSED',
          message: 'Bạn đã vượt qua kỳ thi cuối khóa này.',
        });
        return;
      }
      if (!allCohortSessionsCompleted) {
        res.status(403).json({
          success: false,
          status: 403,
          code: 'FINAL_EXAM_PREREQUISITES_INCOMPLETE',
          message: `Bạn cần hoàn thành tối thiểu ${requiredSessionsCount}/${totalCohortSessionsCount} buổi học (hiện đạt ${completedSessionsCount} buổi) trước khi bắt đầu kỳ thi cuối khóa.`,
        });
        return;
      }
    }

    const openAttempt = await getOrCreateOpenAttempt({
      assessment,
      accountId: req.user!.id,
    });

    res.status(200).json({
      attemptId: String(openAttempt.id),
      assessmentId: String(assessment.id),
      attemptNumber: openAttempt.attemptNumber,
      startedAt: openAttempt.startedAt.toISOString(),
      expiresAt: openAttempt.expiresAt ? openAttempt.expiresAt.toISOString() : null,
      integrityStatus: openAttempt.integrityStatus,
      totalRiskScore: Number(openAttempt.totalRiskScore),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * Route `POST /api/v1/assessments/:assessmentId/submit` — Nộp bài làm để chấm tự động, cập nhật Elo-IRT và xét cấp chứng chỉ.
 *
 * - **Liên kết luồng (Cross-layer):**
 *   + Frontend gọi từ: `assessmentApi.submitAssessmentAttempt(assessmentId, answers)` (`apps/web/src/services/assessment.api.ts`).
 *   + Gọi nội bộ: `gradeAndRecordAssessmentSubmission()`.
 */
// 4.2 POST /assessments/:assessmentId/submit
const submitSchema = z.object({
  answers: z.union([
    z.record(z.string(), z.union([z.number().int(), z.string()])),
    z.array(z.number().int()),
    z.array(
      z.object({
        itemId: z.union([z.number(), z.string()]).optional(),
        itemOrder: z.number().int().positive().optional(),
        questionNumber: z.number().int().positive().optional(),
        selectedIndex: z.number().int().min(-1).optional(),
        selectedIdx: z.number().int().min(-1).optional(),
        chosenIndex: z.number().int().min(-1).optional(),
        selectedOptionId: z.string().optional(),
        answerText: z.string().optional(),
      })
    ),
  ]),
  telemetryLog: z.unknown().optional(),
});

assessmentRouter.post(
  '/assessments/:assessmentId/submit',
  requireAuth,
  validate(submitSchema),
  async (req, res, next) => {
    try {
      const assessment = await resolveAssessment(req.params.assessmentId);
      if (!assessment) {
        res.status(404).json({
          success: false,
          status: 404,
          code: 'ASSESSMENT_NOT_FOUND',
          message: 'Không tìm thấy bài kiểm tra',
          error: {
            code: 'ASSESSMENT_NOT_FOUND',
            message: 'Không tìm thấy bài kiểm tra',
          },
        });
        return;
      }

      const result = await gradeAndRecordAssessmentSubmission({
        assessment,
        accountId: req.user!.id,
        userRole: req.user!.role,
        rawAnswers: req.body.answers,
      });

      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

/**
 * Handler cho `GET /api/v1/assessments/:assessmentId/result` (& `/results`) — Trả kết quả chi tiết kèm đáp án & lời giải sau khi đã nộp.
 *
 * - **Liên kết luồng (Cross-layer):**
 *   + Frontend gọi từ: `assessmentApi.getAssessmentResult(assessmentId)` (`apps/web/src/services/assessment.api.ts`).
 *   + Đọc DB: `assessments`, `assessment_attempts`, `assessment_items`, `submission_answers`, `skills`, `student_skill_states`.
 */
// 4.3 GET /assessments/:assessmentId/result & /assessments/:assessmentId/results
async function handleGetAssessmentResult(req: any, res: any, next: any) {
  try {
    const assessment = await resolveAssessment(req.params.assessmentId);
    if (!assessment) {
      res.status(404).json({
        success: false,
        status: 404,
        code: 'ASSESSMENT_NOT_FOUND',
        message: 'Không tìm thấy bài kiểm tra',
        error: {
          code: 'ASSESSMENT_NOT_FOUND',
          message: 'Không tìm thấy bài kiểm tra',
        },
      });
      return;
    }

    const accountId = req.user!.id;
    const allMyAttempts = await db
      .select()
      .from(assessmentAttempts)
      .where(
        and(
          eq(assessmentAttempts.assessmentId, assessment.id),
          eq(assessmentAttempts.accountId, accountId)
        )
      )
      .orderBy(desc(assessmentAttempts.submittedAt), desc(assessmentAttempts.startedAt));

    const attempt = allMyAttempts.find((a) => a.submittedAt !== null);

    if (!attempt) {
      res.status(404).json({
        success: false,
        status: 404,
        code: 'ATTEMPT_NOT_FOUND',
        message: 'Chưa có kết quả bài làm đã nộp',
        error: {
          code: 'ATTEMPT_NOT_FOUND',
          message: 'Chưa có kết quả bài làm đã nộp',
        },
      });
      return;
    }

    const [items, allSkills, cohortAssessments] = await Promise.all([
      db
        .select()
        .from(assessmentItems)
        .where(eq(assessmentItems.assessmentId, assessment.id))
        .orderBy(asc(assessmentItems.itemOrder)),
      db.select().from(skills),
      db
        .select()
        .from(assessments)
        .where(eq(assessments.cohortId, assessment.cohortId)),
    ]);

    const finalExam = cohortAssessments.find((a) => a.purpose === 'FINAL_EXAM');
    const skillMap = new Map(allSkills.map((s) => [s.id, s]));
    const isFinalExam = assessment.purpose === 'FINAL_EXAM';

    const questionsWithExplanations = items.map((item, idx) => {
      const pCfg = (item.promptConfig || {}) as PromptConfigShape;
      const gCfg = (item.gradingConfig || {}) as GradingConfigShape;
      const sk = skillMap.get(item.skillId);
      const jumpSec = gCfg.reviewJumpSec ?? 180;

      return {
        id: String(item.id),
        number: pCfg.number ?? item.itemOrder ?? idx + 1,
        scenarioTag:
          pCfg.scenarioTag || (isFinalExam ? 'Tình huống thực chiến' : 'Câu hỏi củng cố'),
        skillId: String(item.skillId),
        skillCode: sk?.code || String(item.skillId),
        skillName: sk?.name || '',
        prompt: pCfg.prompt || pCfg.question || '',
        options: Array.isArray(pCfg.options) ? pCfg.options : [],
        correctIndex: resolveCorrectOptionIndex(gCfg),
        explanation: item.explanationMd || '',
        reviewTimestampLabel: gCfg.reviewTimestampLabel || '03:00 — 04:00',
        reviewJumpSec: jumpSec,
        reviewSegmentRangeSec: gCfg.reviewSegmentRangeSec || [jumpSec, jumpSec + 60],
        slideLabel: pCfg.slideLabel || '',
      };
    });

    const [answers, userSkills] = await Promise.all([
      db
        .select()
        .from(submissionAnswers)
        .where(eq(submissionAnswers.attemptId, attempt.id)),
      db
        .select()
        .from(studentSkillStates)
        .where(eq(studentSkillStates.accountId, accountId)),
    ]);

    const answerByItemId = new Map(answers.map((a) => [a.itemId, a]));
    const selectedAnswers: Record<number, number> = {};
    const selectedIndices: number[] = [];

    // Bước 3: Chấm điểm từng câu hỏi (hỗ trợ nhiều định dạng payload đáp án) và trích xuất danh sách câu làm sai để ôn tập theo mốc giây
  items.forEach((item, idx) => {
      const pCfg = (item.promptConfig || {}) as PromptConfigShape;
      const qNum = pCfg.number ?? item.itemOrder ?? idx + 1;
      const ans = answerByItemId.get(item.id);
      const rData = (ans?.responseData || {}) as { selectedIndex?: number };
      const chosen = rData.selectedIndex ?? -1;
      selectedAnswers[qNum] = chosen;
      selectedIndices.push(chosen);
    });

    const storedWrongItems = Array.isArray(attempt.remedialRecommendations)
      ? attempt.remedialRecommendations
      : [];

    const scorePercent = Math.round(Number(attempt.scorePct ?? 0));
    const scoreOutOf10 = Number((scorePercent / 10).toFixed(1));
    const passed = Boolean(attempt.isPassed);
    const correctCount =
      answers.length > 0
        ? answers.filter((a) => a.isCorrect).length
        : Math.round((scorePercent / 100) * items.length);

    const updatedSkills = userSkills.map((us) => {
      const sk = skillMap.get(us.skillId);
      const currentScore = normalizeMasteryScore(us.masteryScore);
      const rawTrend = Number(us.trend || 0);
      const deltaPoints = Math.abs(rawTrend) <= 1 && rawTrend !== 0
        ? Math.round(rawTrend * 100)
        : Math.round(rawTrend);
      return {
        skillId: String(us.skillId),
        code: sk?.code || String(us.skillId),
        name: sk?.name || '',
        skillName: sk?.name || '',
        previousScore: Math.min(100, Math.max(0, currentScore - deltaPoints)),
        newScore: currentScore,
        delta: deltaPoints >= 0 ? `+${deltaPoints} điểm` : `${deltaPoints} điểm`,
      };
    });

    const submission = {
      attemptId: String(attempt.id),
      assessmentId: String(assessment.id),
      title: assessment.title,
      isFinalExam,
      submittedAt: (attempt.submittedAt || attempt.startedAt).toLocaleString('vi-VN'),
      totalQuestions: items.length,
      correctCount,
      totalScore: Number(attempt.totalScore ?? correctCount),
      maxPossibleScore: Number(attempt.maxPossibleScore ?? items.length),
      scoreOutOf10,
      scorePercent,
      scorePct: scorePercent,
      passed,
      isPassed: passed,
      selectedAnswers,
      selectedIndices,
      integrityStatus: attempt.integrityStatus,
      totalRiskScore: Number(attempt.totalRiskScore ?? 0),
      verdictNote: attempt.verdictNote || undefined,
      wrongItems: storedWrongItems,
      remedialRecommendations: storedWrongItems,
      updatedSkills,
    };

    res.json({
      ...submission,
      cohortId: String(assessment.cohortId),
      sessionId: assessment.sessionId ? String(assessment.sessionId) : undefined,
      finalExamId: finalExam ? String(finalExam.id) : undefined,
      hasStoredAttempt: true,
      hasPassedFinalExam: Boolean(isFinalExam && passed),
      questionsWithExplanations,
      submission,
      attempt,
      answers,
    });
  } catch (err) {
    next(err);
  }
}

assessmentRouter.get('/assessments/:assessmentId/result', requireAuth, handleGetAssessmentResult);
assessmentRouter.get('/assessments/:assessmentId/results', requireAuth, handleGetAssessmentResult);

/**
 * Routes `POST /api/v1/assessments/:assessmentId/proctoring-events` & `/assessments/attempts/:attemptId/proctoring-events`
 * — Tiếp nhận sự kiện giám sát thi từ trình duyệt (Edge Tier: chuyển tab, thoát toàn màn hình, mất khuôn mặt...).
 *
 * - **Mục tiêu:** Lọc bỏ sự kiện lành tính (`CAMERA_NORMAL`, `HEARTBEAT`), cộng dồn `riskDelta` vào
 *   `assessment_attempts.total_risk_score` trong Transaction ACID; vượt ngưỡng `>= 60` tự động gắn cờ `FLAGGED`.
 * - **Liên kết luồng (Cross-layer):**
 *   + Frontend gọi từ: `assessmentApi.reportProctoringEvent()` (`apps/web/src/services/assessment.api.ts`).
 *   + Ghi DB: `proctoring_events`, `assessment_attempts`.
 */
// 4.4 POST /assessments/:assessmentId/proctoring-events & /assessments/attempts/:attemptId/proctoring-events
const proctoringEventSchema = z.object({
  tier: z.enum(['EDGE', 'SERVER']).default('EDGE'),
  eventType: z.string().min(1),
  videoOffsetSec: z.number().int().min(0).optional(),
  confidence: z.number().min(0).max(1).default(0.95),
  snapshotR2Key: z.string().optional(),
  snapshotBase64: z.string().optional(),
  snapshotNote: z.string().optional(),
  details: z.record(z.string(), z.unknown()).optional(),
});

assessmentRouter.post(
  '/assessments/:assessmentId/proctoring-events',
  requireAuth,
  validate(proctoringEventSchema),
  async (req, res, next) => {
    try {
      const assessment = await resolveAssessment(req.params.assessmentId);
      if (!assessment) {
        res.status(404).json({
          success: false,
          status: 404,
          code: 'ASSESSMENT_NOT_FOUND',
          message: 'Không tìm thấy bài kiểm tra',
        });
        return;
      }

      // Chỉ học viên đã ghi danh (hoặc giảng viên phụ trách / admin) mới được gửi dữ liệu giám sát:
      // chặn người ngoài lớp tự tạo lượt thi và đẩy ảnh/âm thanh sang AI Service.
      await verifyAssessmentAccess({
        assessment,
        userId: req.user!.id,
        userRole: String(req.user!.role || '').toUpperCase(),
      });

      const accountId = req.user!.id;
      const {
        tier,
        eventType,
        videoOffsetSec,
        confidence,
        snapshotR2Key,
        snapshotBase64,
        snapshotNote,
        details,
      } = req.body;

      const policy = await getAcademicCompletionPolicy();
      const classified = classifyIncomingProctoringEvent(
        eventType,
        details,
        policy.proctoringRiskWeights
      );
      if (classified.benign) {
        res.status(200).json({
          assessmentId: String(assessment.id),
          recorded: false,
          benign: true,
          eventType,
          riskDelta: 0,
          timestamp: new Date().toISOString(),
        });
        return;
      }

      // Auto-resolve or create open attempt so live proctoring events are NEVER dropped!
      // Bước 3: Nếu CV/VLM phát hiện vi phạm có `riskDelta > 0`, ghi biên bản vào `proctoring_events` & cộng dồn điểm rủi ro (`>= ngưỡng -> FLAGGED`)
      const attempt = await getOrCreateOpenAttempt({ assessment, accountId });

      let resolvedSnapshotKey: string | null = snapshotR2Key || null;
      if (!resolvedSnapshotKey && snapshotBase64 && snapshotBase64.length > 128) {
        try {
          const jpegBuf = stripBase64ImagePrefix(snapshotBase64);
          if (jpegBuf.byteLength > 256) {
            resolvedSnapshotKey = await saveProctoringJpegBuffer({
              category: 'evidence',
              ownerKey: `att-${attempt.id}`,
              jpegBuffer: jpegBuf,
            });
          }
        } catch {
          // Không làm gián đoạn phiên thi nếu lưu ảnh đính kèm gặp lỗi tạm
        }
      }

      const newTotalRisk = Number(attempt.totalRiskScore) + classified.riskDelta;
      const newIntegrityStatus =
        attempt.integrityStatus === 'CONFIRMED_CHEAT'
          ? 'CONFIRMED_CHEAT'
          : newTotalRisk >= policy.proctoringFlagRiskThreshold
            ? 'FLAGGED'
            : attempt.integrityStatus;

      await db.transaction(async (tx) => {
        await tx.insert(proctoringEvents).values({
          attemptId: attempt.id,
          tier,
          eventType: classified.eventType,
          videoOffsetSec,
          confidence,
          riskDelta: classified.riskDelta.toFixed(2),
          snapshotR2Key: resolvedSnapshotKey ?? undefined,
          details: {
            ...(details || {}),
            rawEventType: eventType,
            evidenceUrl: resolvedSnapshotKey,
            note: snapshotNote,
          },
        });

        await tx
          .update(assessmentAttempts)
          .set({
            totalRiskScore: newTotalRisk.toFixed(2),
            integrityStatus: newIntegrityStatus,
          })
          .where(eq(assessmentAttempts.id, attempt.id));
      });

      res.status(201).json({
        attemptId: String(attempt.id),
        assessmentId: String(assessment.id),
        recorded: true,
        eventType: classified.eventType,
        riskDelta: classified.riskDelta,
        newTotalRiskScore: newTotalRisk,
        integrityStatus: newIntegrityStatus,
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      next(err);
    }
  }
);

assessmentRouter.post(
  '/assessments/attempts/:attemptId/proctoring-events',
  requireAuth,
  validate(proctoringEventSchema),
  async (req, res, next) => {
    try {
      const attemptId = Number(req.params.attemptId);
      const { tier, eventType, videoOffsetSec, confidence, snapshotR2Key, snapshotNote, details } =
        req.body;

      const [attempt] = await db
        .select()
        .from(assessmentAttempts)
        .where(eq(assessmentAttempts.id, attemptId))
        .limit(1);

      if (!attempt) {
        res.status(404).json({
          success: false,
          status: 404,
          code: 'ATTEMPT_NOT_FOUND',
          message: 'Không tìm thấy lượt làm bài',
        });
        return;
      }

      if (req.user!.role === 'STUDENT' && Number(attempt.accountId) !== Number(req.user!.id)) {
        res.status(403).json({
          success: false,
          status: 403,
          code: 'FORBIDDEN_ATTEMPT_OWNER',
          message: 'Bạn không có quyền gửi sự kiện giám sát cho lượt thi của người khác',
        });
        return;
      }

      const policy = await getAcademicCompletionPolicy();
      const classified = classifyIncomingProctoringEvent(
        eventType,
        details,
        policy.proctoringRiskWeights
      );
      if (classified.benign) {
        res.status(200).json({
          recorded: false,
          benign: true,
          riskDelta: 0,
          newTotalRiskScore: Number(attempt.totalRiskScore),
          integrityStatus: attempt.integrityStatus,
        });
        return;
      }

      const newTotalRisk = Number(attempt.totalRiskScore) + classified.riskDelta;
      const newIntegrityStatus =
        attempt.integrityStatus === 'CONFIRMED_CHEAT'
          ? 'CONFIRMED_CHEAT'
          : newTotalRisk >= policy.proctoringFlagRiskThreshold
            ? 'FLAGGED'
            : attempt.integrityStatus;

      await db.transaction(async (tx) => {
        await tx.insert(proctoringEvents).values({
          attemptId,
          tier,
          eventType: classified.eventType,
          videoOffsetSec,
          confidence,
          riskDelta: classified.riskDelta.toFixed(2),
          snapshotR2Key,
          details: { ...(details || {}), rawEventType: eventType, note: snapshotNote },
        });

        await tx
          .update(assessmentAttempts)
          .set({
            totalRiskScore: newTotalRisk.toFixed(2),
            integrityStatus: newIntegrityStatus,
          })
          .where(eq(assessmentAttempts.id, attemptId));
      });

      res.status(201).json({
        recorded: true,
        eventType: classified.eventType,
        riskDelta: classified.riskDelta,
        newTotalRiskScore: newTotalRisk,
        integrityStatus: newIntegrityStatus,
      });
    } catch (err) {
      next(err);
    }
  }
);

/**
 * Route `POST /api/v1/assessments/:assessmentId/proctoring-snapshot` — Phân tích khung hình Webcam 2 tầng (Computer Vision + VLM) qua AI Service.
 *
 * - **Mục tiêu:** Chuyển ảnh Base64 thí sinh chụp định kỳ sang Python AI Service để chạy:
 *   + Tầng 1 (CV tốc độ cao): MediaPipe / OpenCV YuNet đếm mặt + SolvePnP ước lượng góc quay đầu (`headPose`) + YOLOv8n ONNX phát hiện điện thoại/vật cấm.
 *   + Tầng 2 (VLM leo thang): Gemini Vision xác nhận khi có nghi vấn (`escalateVlm: true`).
 *   + Nếu phát hiện vi phạm (`riskDelta > 0`), ghi log vào `proctoring_events (tier = 'SERVER')` và cập nhật `total_risk_score` (`>= 60 -> FLAGGED`).
 * - **Liên kết luồng (Cross-layer):**
 *   + Frontend gọi từ: `assessmentApi.analyzeProctoringSnapshot()` (`apps/web/src/services/assessment.api.ts`).
 *   + Gọi AI Service: `POST /api/v1/ai/proctoring/analyze-frame` (`apps/ai-service/src/api/routes/proctoring_ai.py` -> `analyze_proctoring_frame_endpoint`, timeout `6500ms`).
 *   + Fallback: Nếu AI Service offline/timeout, giữ nguyên `FALLBACK_HEARTBEAT` (`state: 'NORMAL', riskDelta: 0`) để không đánh oan thí sinh.
 *   + Ghi DB: `proctoring_events`, `assessment_attempts`.
 */
// 4.5 POST /assessments/:assessmentId/proctoring-snapshot
//     Two-Tier Edge-Cloud CV Analysis (MediaPipe/YuNet + SolvePnP + YOLOv8n ONNX + Gemini Vision)
const proctoringSnapshotSchema = z.object({
  imageBase64: z.string().min(32),
  videoOffsetSec: z.number().int().min(0).optional(),
  escalateVlm: z.boolean().default(true),
});

interface AiProctoringCvResult {
  status: string;
  detectorTier1?: string;
  yoloObjectDetectorActive?: boolean;
  vlmTier2Escalation?: Record<string, unknown> | null;
  state: 'NORMAL' | 'WARNING' | 'ALERT';
  eventType: string;
  confidence: number;
  riskDelta: number;
  message: string;
  faceCount: number;
  headPose: { yawDeg: number; pitchDeg: number; rollDeg: number };
  prohibitedObjects: Array<Record<string, unknown>>;
  latencyMs?: number;
}

assessmentRouter.post(
  '/assessments/:assessmentId/proctoring-snapshot',
  requireAuth,
  validate(proctoringSnapshotSchema),
  async (req, res, next) => {
    try {
      const assessment = await resolveAssessment(req.params.assessmentId);
      if (!assessment) {
        res.status(404).json({
          success: false,
          status: 404,
          code: 'ASSESSMENT_NOT_FOUND',
          message: 'Không tìm thấy bài kiểm tra',
        });
        return;
      }

      // Chỉ học viên đã ghi danh (hoặc giảng viên phụ trách / admin) mới được gửi dữ liệu giám sát:
      // chặn người ngoài lớp tự tạo lượt thi và đẩy ảnh/âm thanh sang AI Service.
      await verifyAssessmentAccess({
        assessment,
        userId: req.user!.id,
        userRole: String(req.user!.role || '').toUpperCase(),
      });

      const accountId = req.user!.id;
      const { imageBase64, videoOffsetSec, escalateVlm } = req.body;

      // Bước 1: Chuẩn bị kết quả Fallback mặc định `NORMAL` (tránh đánh oan thí sinh nếu AI Service tạm ngắt)
      let cvResult: AiProctoringCvResult = {
        status: 'FALLBACK_HEARTBEAT',
        detectorTier1: 'CLIENT_WEBCAM_STREAM',
        yoloObjectDetectorActive: false,
        vlmTier2Escalation: null,
        state: 'NORMAL',
        eventType: 'CAMERA_NORMAL',
        confidence: 0.95,
        riskDelta: 0,
        message: 'Khung hình Camera ổn định — Tiếp tục làm bài thi.',
        faceCount: 1,
        headPose: { yawDeg: 0, pitchDeg: 0, rollDeg: 0 },
        prohibitedObjects: [],
        latencyMs: 0,
      };

      // Bước 2: Gửi ảnh chụp Base64 qua cổng tập trung `aiServiceClient.analyzeProctoringFrame()`
      // (`POST /api/v1/ai/proctoring/analyze-frame`, gắn đúng header `X-Internal-Key` & `X-Request-ID`).
      try {
        const parsed = await aiServiceClient.analyzeProctoringFrame<Partial<AiProctoringCvResult>>(
          { imageBase64, escalateVlm },
          req.correlationId
        );
        if (parsed && typeof parsed.eventType === 'string') {
          cvResult = {
            ...cvResult,
            ...parsed,
          };
        }
      } catch {
        // AI microservice offline in standalone dev: keep exam smooth without false strikes
      }

      const policy = await getAcademicCompletionPolicy();
      const classified = classifyIncomingProctoringEvent(
        cvResult.eventType,
        {
          faceCount: cvResult.faceCount,
        },
        policy.proctoringRiskWeights
      );

      if (classified.benign || cvResult.riskDelta <= 0) {
        res.status(200).json({
          assessmentId: String(assessment.id),
          recorded: false,
          ...cvResult,
          riskDelta: 0,
          timestamp: new Date().toISOString(),
        });
        return;
      }

      // Bước 3: Nếu CV/VLM phát hiện vi phạm có trọng số cấu hình `> 0`, ghi biên bản vào `proctoring_events` & cộng dồn điểm rủi ro
      const attempt = await getOrCreateOpenAttempt({ assessment, accountId });
      const appliedRisk = classified.riskDelta;
      const newTotalRisk = Number(attempt.totalRiskScore) + appliedRisk;
      const newIntegrityStatus =
        attempt.integrityStatus === 'CONFIRMED_CHEAT'
          ? 'CONFIRMED_CHEAT'
          : newTotalRisk >= policy.proctoringFlagRiskThreshold
            ? 'FLAGGED'
            : attempt.integrityStatus;

      let snapshotUrl: string | null = null;
      try {
        const jpegBuf = stripBase64ImagePrefix(imageBase64);
        if (jpegBuf.byteLength > 256) {
          snapshotUrl = await saveProctoringJpegBuffer({
            category: 'evidence',
            ownerKey: `att-${attempt.id}`,
            jpegBuffer: jpegBuf,
          });
        }
      } catch {
        // Không làm gián đoạn phiên thi nếu lưu ảnh bằng chứng tạm gián đoạn
      }

      await db.transaction(async (tx) => {
        await tx.insert(proctoringEvents).values({
          attemptId: attempt.id,
          tier: 'SERVER',
          eventType: classified.eventType,
          videoOffsetSec,
          confidence: Math.min(1, Math.max(0, Number(cvResult.confidence ?? 0.9))),
          riskDelta: appliedRisk.toFixed(2),
          snapshotR2Key: snapshotUrl,
          details: {
            detectorTier1: cvResult.detectorTier1,
            yoloObjectDetectorActive: cvResult.yoloObjectDetectorActive,
            faceCount: cvResult.faceCount,
            headPose: cvResult.headPose,
            prohibitedObjects: cvResult.prohibitedObjects,
            vlmTier2Escalation: cvResult.vlmTier2Escalation,
            evidenceUrl: snapshotUrl,
            note: cvResult.message,
          },
        });

        await tx
          .update(assessmentAttempts)
          .set({
            totalRiskScore: newTotalRisk.toFixed(2),
            integrityStatus: newIntegrityStatus,
          })
          .where(eq(assessmentAttempts.id, attempt.id));
      });

      res.status(201).json({
        attemptId: String(attempt.id),
        assessmentId: String(assessment.id),
        recorded: true,
        ...cvResult,
        evidenceUrl: snapshotUrl,
        eventType: classified.eventType,
        riskDelta: appliedRisk,
        newTotalRiskScore: newTotalRisk,
        integrityStatus: newIntegrityStatus,
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      next(err);
    }
  }
);

/**
 * Route `POST /api/v1/assessments/:assessmentId/verify-checkin-face` — Xác thực danh tính thí sinh đầu giờ thi
 * bằng mô hình sinh trắc học ArcFace 512 chiều đối chiếu với ảnh mẫu đã đăng ký trong Hồ sơ cá nhân.
 */
const verifyCheckinFaceSchema = z.object({
  imageBase64: z.string().min(64),
});

assessmentRouter.post(
  '/assessments/:assessmentId/verify-checkin-face',
  requireAuth,
  validate(verifyCheckinFaceSchema),
  async (req, res, next) => {
    try {
      const assessment = await resolveAssessment(req.params.assessmentId);
      if (!assessment) {
        res.status(404).json({
          success: false,
          status: 404,
          code: 'ASSESSMENT_NOT_FOUND',
          message: 'Không tìm thấy bài thi',
        });
        return;
      }

      // Chỉ học viên đã ghi danh (hoặc giảng viên phụ trách / admin) mới được gửi dữ liệu giám sát:
      // chặn người ngoài lớp tự tạo lượt thi và đẩy ảnh/âm thanh sang AI Service.
      await verifyAssessmentAccess({
        assessment,
        userId: req.user!.id,
        userRole: String(req.user!.role || '').toUpperCase(),
      });

      const [prof] = await db
        .select({
          faceReferenceR2Key: userProfiles.faceReferenceR2Key,
          faceEmbedding: userProfiles.faceEmbedding,
        })
        .from(userProfiles)
        .where(eq(userProfiles.accountId, req.user!.id))
        .limit(1);

      if (!prof || !Array.isArray(prof.faceEmbedding) || prof.faceEmbedding.length !== 512) {
        const message =
          'Bạn chưa đăng ký Khuôn mặt mẫu dự thi trong Hồ sơ cá nhân. Vui lòng cập nhật khuôn mặt trước khi bắt đầu bài thi.';
        res.status(400).json({
          success: false,
          status: 400,
          code: 'FACE_REFERENCE_NOT_ENROLLED',
          message,
          error: { code: 'FACE_REFERENCE_NOT_ENROLLED', message },
        });
        return;
      }

      let verifyRes: Awaited<ReturnType<typeof aiServiceClient.verifyReferenceFace>>;
      try {
        verifyRes = await aiServiceClient.verifyReferenceFace(
          {
            imageBase64: req.body.imageBase64,
            referenceEmbedding512: prof.faceEmbedding,
            threshold: 0.38,
          },
          req.correlationId
        );
      } catch {
        // Không thể tự cho qua khi thiếu AI (sẽ thành lỗ hổng thi hộ) -> báo rõ 503 thay vì lỗi 500 chung chung.
        const message =
          'Dịch vụ xác minh khuôn mặt tạm thời không khả dụng. Vui lòng thử lại sau ít phút hoặc liên hệ giảng viên.';
        res.status(503).json({
          success: false,
          status: 503,
          code: 'AI_SERVICE_UNAVAILABLE',
          message,
          error: { code: 'AI_SERVICE_UNAVAILABLE', message },
        });
        return;
      }

      res.json({
        verified: Boolean(verifyRes.matched),
        status: verifyRes.status,
        matchPercent: verifyRes.matchPercent,
        cosineSimilarity: verifyRes.cosineSimilarity,
        faceCount: verifyRes.faceCount,
        headPose: verifyRes.headPose,
        faceReferenceUrl: resolveDisplayableProctoringImageUrl(prof.faceReferenceR2Key),
        message: verifyRes.messageVi,
      });
    } catch (err) {
      next(err);
    }
  }
);

/**
 * Route `POST /api/v1/assessments/:assessmentId/proctoring-audio` — Giám sát âm thanh phòng thi bằng Silero VAD ONNX
 * (chỉ phát hiện hội thoại / đọc nhắc bài kéo dài >= 2.2s, tự lọc tiếng gõ phím & tạp âm nền, kèm lưu ảnh Webcam tại thời điểm phát hiện tiếng nói).
 */
const proctoringAudioSchema = z.object({
  audioBase64: z.string().min(64),
  extHint: z.string().default('.wav'),
  videoOffsetSec: z.number().int().min(0).optional(),
  snapshotBase64: z.string().optional(),
});

assessmentRouter.post(
  '/assessments/:assessmentId/proctoring-audio',
  requireAuth,
  validate(proctoringAudioSchema),
  async (req, res, next) => {
    try {
      const assessment = await resolveAssessment(req.params.assessmentId);
      if (!assessment) {
        res.status(404).json({
          success: false,
          status: 404,
          code: 'ASSESSMENT_NOT_FOUND',
          message: 'Không tìm thấy bài thi',
        });
        return;
      }

      // Chỉ học viên đã ghi danh (hoặc giảng viên phụ trách / admin) mới được gửi dữ liệu giám sát:
      // chặn người ngoài lớp tự tạo lượt thi và đẩy ảnh/âm thanh sang AI Service.
      await verifyAssessmentAccess({
        assessment,
        userId: req.user!.id,
        userRole: String(req.user!.role || '').toUpperCase(),
      });

      const accountId = req.user!.id;
      const { audioBase64, extHint, videoOffsetSec, snapshotBase64 } = req.body;

      let vadRes = {
        status: 'FALLBACK',
        speechDetected: false,
        eventType: 'AUDIO_NORMAL',
        speechDurationSec: 0,
        longestContinuousSpeechSec: 0,
        maxSpeechProb: 0,
        riskDelta: 0,
        messageVi: 'Không gian âm thanh phòng thi yên tĩnh.',
      };

      try {
        vadRes = await aiServiceClient.analyzeProctoringAudio(
          { audioBase64, extHint, speechThresholdSec: 2.2 },
          req.correlationId
        );
      } catch {
        // Fallback yên tĩnh nếu AI service tạm ngắt
      }

      if (!vadRes.speechDetected || vadRes.riskDelta <= 0) {
        res.json({
          assessmentId: String(assessment.id),
          recorded: false,
          ...vadRes,
        });
        return;
      }

      const attempt = await getOrCreateOpenAttempt({ assessment, accountId });
      let audioSnapshotUrl: string | null = null;
      if (snapshotBase64 && snapshotBase64.length > 128) {
        try {
          const jpegBuf = stripBase64ImagePrefix(snapshotBase64);
          if (jpegBuf.byteLength > 256) {
            audioSnapshotUrl = await saveProctoringJpegBuffer({
              category: 'evidence',
              ownerKey: `att-${attempt.id}`,
              jpegBuffer: jpegBuf,
            });
          }
        } catch {
          // Không gián đoạn phiên thi nếu lưu ảnh đính kèm gặp lỗi tạm
        }
      }

      const appliedRisk = 20;
      const newTotalRisk = Number(attempt.totalRiskScore) + appliedRisk;
      const newIntegrityStatus =
        attempt.integrityStatus === 'CONFIRMED_CHEAT'
          ? 'CONFIRMED_CHEAT'
          : newTotalRisk >= 60
            ? 'FLAGGED'
            : attempt.integrityStatus;

      await db.transaction(async (tx) => {
        await tx.insert(proctoringEvents).values({
          attemptId: attempt.id,
          tier: 'SERVER',
          eventType: 'AUDIO_SPEECH_DETECTED',
          videoOffsetSec,
          confidence: Math.min(1, Math.max(0, Number(vadRes.maxSpeechProb || 0.9))),
          riskDelta: appliedRisk.toFixed(2),
          snapshotR2Key: audioSnapshotUrl ?? undefined,
          details: {
            speechDurationSec: vadRes.speechDurationSec,
            longestContinuousSpeechSec: vadRes.longestContinuousSpeechSec,
            evidenceUrl: audioSnapshotUrl,
            note: vadRes.messageVi,
          },
        });

        await tx
          .update(assessmentAttempts)
          .set({
            totalRiskScore: newTotalRisk.toFixed(2),
            integrityStatus: newIntegrityStatus,
          })
          .where(eq(assessmentAttempts.id, attempt.id));
      });

      res.status(201).json({
        attemptId: String(attempt.id),
        assessmentId: String(assessment.id),
        recorded: true,
        ...vadRes,
        newTotalRiskScore: newTotalRisk,
        integrityStatus: newIntegrityStatus,
      });
    } catch (err) {
      next(err);
    }
  }
);
