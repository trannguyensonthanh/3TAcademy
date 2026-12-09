/**
 * ============================================================================
 * TỆP: apps/api/src/integrations/learningAnalytics.service.ts
 * VAI TRÒ:
 *   Bộ máy Phân tích Hành vi Học tập, Dự báo Sớm Nguy cơ Bỏ học (`V1`),
 *   Đo lường Chuyển đổi Nhắc nhở AI (`acted_at`) & Đề xuất Lộ trình Ôn tập Cá nhân hóa.
 *
 * Bám sát Đề cương Mục 3.1, 3.3 & 3.6:
 *   1. Tính điểm `dropout_risk_score` (`0..1`), `risk_level` (`LOW | MEDIUM | HIGH`) và
 *      lý do giải thích tiếng Việt (`riskReasonsVi`) từ 4 đặc trưng thực tế:
 *      - `F_pace` (0.35): Độ trễ hoàn thành trên số buổi đã có bản ghi `REPLAY_READY`.
 *      - `F_inactivity` (0.25): Độ trễ ngày hoạt động thật (`MAX` tiến độ video, nộp bài, hỏi AI, đăng nhập).
 *      - `F_quiz` (0.25): Tỷ lệ trượt bài kiểm tra & khoảng hụt điểm dưới ngưỡng chuẩn.
 *      - `F_video` (0.15): Bỏ dở sớm video bài giảng (`< 40%` thời lượng).
 *   2. Khép kín vòng phản hồi `notifications.acted_at`:
 *      - Khi bấm trực tiếp vào thông báo nhắc học (`POST /me/notifications/:id/act`)
 *      - Hoặc tự động quy cho thông báo `AI_STUDY_REMINDER` gửi trong vòng **48 giờ** gần nhất khi học viên
 *        quay lại xem video bài giảng hoặc nộp bài kiểm tra.
 *   3. Sinh Lộ trình Ôn tập & Hoạt động Học tập Cá nhân hóa (`GET /me/study-recommendations`):
 *      - `REMEDIAL_REVIEW`: Bóc trực tiếp câu làm sai (`remedial_recommendations` / `submission_answers`)
 *        & kỹ năng yếu (`mastery_score < 70`) gắn đúng mốc giây video `[MM:SS – MM:SS]` và trang Slide PDF.
 *      - `RESUME_VIDEO`: Tiếp tục bài giảng đang dừng dở tại đúng giây `lastPositionSec`.
 *      - `NEXT_MILESTONE`: Buổi học tiếp theo cần mở khóa hoặc Kỳ thi cuối khóa khi đã đủ điều kiện.
 * ============================================================================
 */
import { and, asc, desc, eq, gte, inArray, isNull } from 'drizzle-orm';
import { db } from '../db/index.js';
import {
  accounts,
  assessments,
  assessmentAttempts,
  assessmentItems,
  chatMessages,
  chatSessions,
  classSessions,
  cohorts,
  courseSkills,
  courses,
  enrollments,
  knowledgeChunks,
  notifications,
  sessionProgress,
  skills,
  studentSkillStates,
  submissionAnswers,
} from '../db/schema/index.js';
import {
  computeRequiredSessionsCount,
  getAcademicCompletionPolicy,
} from '../config/academicPolicy.js';
import { normalizeMasteryScore } from '../db/helpers.js';
import { logger } from '../config/logger.js';
import { aiServiceClient } from './aiService.client.js';
import { recordLearnerInteraction } from './courseRecommendation.service.js';

export type DropoutRiskLevel = 'LOW' | 'MEDIUM' | 'HIGH';

export interface EnrollmentEngagementInput {
  enrollmentId: string;
  status: string;
  finalExamPassed: boolean;
  totalSessionsCount: number;
  replayReadySessionsCount: number;
  completedSessionsCount: number;
  daysSinceLastActivity: number;
  daysSinceEnrolled: number;
  failedQuizAttemptsCount: number;
  totalQuizAttemptsCount: number;
  bestFailedQuizScorePct: number | null;
  passScorePct: number;
  uncompletedSessionsWithEarlyPauseCount: number;
  startedUncompletedSessionsCount: number;
  strugglingQuizLabel?: string | null;
  pausedVideoLabel?: string | null;
}

export interface DropoutRiskEvaluation {
  enrollmentId: string;
  dropoutRiskScore: number;
  riskLevel: DropoutRiskLevel;
  featureBreakdown: {
    paceLag: number;
    inactivity: number;
    quizStruggle: number;
    videoDropoff: number;
    synergyBoost: number;
  };
  riskReasonsVi: string[];
  lastActivityAt: Date;
}

export type StudyRecommendationPriorityType =
  | 'REMEDIAL_REVIEW'
  | 'RESUME_VIDEO'
  | 'NEXT_MILESTONE';

export interface PersonalizedStudyActivityItem {
  id: string;
  type: StudyRecommendationPriorityType;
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
    highestRiskLevel: DropoutRiskLevel;
    activeCohortsCount: number;
  };
  activities: PersonalizedStudyActivityItem[];
}

function clip01(val: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(val) ? val : 0));
}

function formatMmSs(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const mm = String(Math.floor(safe / 60)).padStart(2, '0');
  const ss = String(safe % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

export function classifyDropoutRiskLevel(score: number): DropoutRiskLevel {
  if (score >= 0.65) return 'HIGH';
  if (score >= 0.35) return 'MEDIUM';
  return 'LOW';
}

/**
 * Mô hình 4 đặc trưng dự báo sớm nguy cơ bỏ học (`V1`), đồng nhất toán học 100% với
 * `apps/ai-service/src/analytics/dropout_model.py`.
 */
export function evaluateDropoutRiskDeterministic(
  features: EnrollmentEngagementInput
): Omit<DropoutRiskEvaluation, 'lastActivityAt'> {
  const statusUpper = String(features.status || 'ACTIVE').trim().toUpperCase();
  if (statusUpper === 'COMPLETED' || features.finalExamPassed) {
    return {
      enrollmentId: String(features.enrollmentId),
      dropoutRiskScore: 0.02,
      riskLevel: 'LOW',
      featureBreakdown: {
        paceLag: 0,
        inactivity: 0,
        quizStruggle: 0,
        videoDropoff: 0,
        synergyBoost: 0,
      },
      riskReasonsVi: ['Đã hoàn thành khóa học'],
    };
  }

  const replayReady = Math.max(0, Math.floor(features.replayReadySessionsCount));
  const completed = Math.max(0, Math.floor(features.completedSessionsCount));
  const daysInactive = Math.max(0, features.daysSinceLastActivity);
  const daysEnrolled = Math.max(0, features.daysSinceEnrolled);
  const failedAttempts = Math.max(0, Math.floor(features.failedQuizAttemptsCount));
  const totalAttempts = Math.max(0, Math.floor(features.totalQuizAttemptsCount));
  const passPct = Math.max(1, features.passScorePct || 70);
  const earlyPauseCnt = Math.max(
    0,
    Math.floor(features.uncompletedSessionsWithEarlyPauseCount)
  );
  const startedUncompletedCnt = Math.max(
    0,
    Math.floor(features.startedUncompletedSessionsCount)
  );

  // 1. F_pace (0.35): Độ trễ tiến độ so với các buổi đã có bản ghi của lớp
  const missingDue = replayReady > 0 ? Math.max(0, replayReady - completed) : 0;
  let fPace = 0;
  if (replayReady > 0) {
    fPace = clip01(missingDue / Math.max(1, replayReady));
    if (daysEnrolled <= 3 && failedAttempts === 0) {
      fPace *= 0.35;
    }
  }

  // 2. F_inactivity (0.25): Độ trễ ngày tương tác gần nhất
  let fInactivity = 0;
  if (
    !(
      replayReady <= 0 &&
      daysEnrolled <= 14 &&
      totalAttempts === 0 &&
      startedUncompletedCnt === 0
    )
  ) {
    fInactivity = clip01(daysInactive / 14);
    if (daysEnrolled <= 3 && failedAttempts === 0) {
      fInactivity *= 0.35;
    }
  }

  // 3. F_quiz (0.25): Mức độ chật vật bài kiểm tra trắc nghiệm
  let fQuiz = 0;
  if (totalAttempts === 0) {
    if (replayReady >= 2 && completed === 0 && daysEnrolled > 5) {
      fQuiz = 0.45;
    }
  } else {
    const failRatio = clip01(failedAttempts / Math.max(1, totalAttempts));
    let deficitRatio = 0;
    if (
      features.bestFailedQuizScorePct !== null &&
      features.bestFailedQuizScorePct !== undefined &&
      features.bestFailedQuizScorePct < passPct
    ) {
      deficitRatio = clip01((passPct - features.bestFailedQuizScorePct) / passPct);
    }
    fQuiz = clip01(0.6 * failRatio + 0.65 * deficitRatio);
  }

  // 4. F_video (0.15): Bỏ dở sớm video bài giảng (< 40% thời lượng)
  const denomVideo = Math.max(
    1,
    replayReady > 0 ? replayReady : Math.max(1, startedUncompletedCnt)
  );
  let fVideo = 0;
  if (earlyPauseCnt > 0) {
    fVideo = clip01(0.45 + 0.55 * (earlyPauseCnt / denomVideo));
  } else if (
    replayReady >= 2 &&
    completed === 0 &&
    startedUncompletedCnt === 0 &&
    daysEnrolled > 5
  ) {
    fVideo = 0.6;
  }

  // Cộng hưởng cảnh báo sớm khi xuất hiện đồng thời >= 2 tín hiệu gặp khó khăn học thuật
  let synergyBoost = 0;
  if ((fPace >= 0.5 && fQuiz >= 0.6) || (fQuiz >= 0.7 && fVideo >= 0.5)) {
    synergyBoost = 0.12;
  } else if (fPace >= 0.65 && fInactivity >= 0.5 && fVideo >= 0.5) {
    synergyBoost = 0.08;
  }

  const rawScore = clip01(
    0.35 * fPace + 0.25 * fInactivity + 0.25 * fQuiz + 0.15 * fVideo + synergyBoost
  );
  const score = Number(Math.max(0.02, rawScore).toFixed(4));
  const riskLevel = classifyDropoutRiskLevel(score);

  const reasonsVi: string[] = [];
  if (replayReady > 0 && missingDue > 0 && !(daysEnrolled <= 3 && failedAttempts === 0)) {
    reasonsVi.push(`Trễ ${missingDue}/${replayReady} buổi đã có bài giảng`);
  }

  if (features.strugglingQuizLabel) {
    reasonsVi.push(`Chưa đạt Quiz ${features.strugglingQuizLabel}`);
  } else if (failedAttempts > 0) {
    if (features.bestFailedQuizScorePct !== null && features.bestFailedQuizScorePct !== undefined) {
      reasonsVi.push(
        `Trượt ${failedAttempts} lượt Quiz (${Math.round(features.bestFailedQuizScorePct)}%)`
      );
    } else {
      reasonsVi.push(`Trượt ${failedAttempts} lượt bài kiểm tra`);
    }
  }

  if (daysInactive >= 5 && (replayReady > 0 || totalAttempts > 0)) {
    reasonsVi.push(`${Math.round(daysInactive)} ngày chưa vào học`);
  }

  if (features.pausedVideoLabel) {
    reasonsVi.push(`Xem dở video ${features.pausedVideoLabel}`);
  } else if (earlyPauseCnt > 0) {
    reasonsVi.push(`Bỏ dở sớm ${earlyPauseCnt} video bài giảng`);
  } else if (
    replayReady >= 2 &&
    completed === 0 &&
    startedUncompletedCnt === 0 &&
    daysEnrolled > 5
  ) {
    reasonsVi.push('Chưa mở xem video bài giảng nào');
  }

  if (reasonsVi.length === 0) {
    if (replayReady <= 0) {
      reasonsVi.push('Lớp mới mở — chờ lịch học chính thức');
    } else if (daysEnrolled <= 3) {
      reasonsVi.push('Học viên mới nhập học');
    } else {
      reasonsVi.push('Đang bám sát tiến độ lớp học');
    }
  }

  return {
    enrollmentId: String(features.enrollmentId),
    dropoutRiskScore: score,
    riskLevel,
    featureBreakdown: {
      paceLag: Number(fPace.toFixed(4)),
      inactivity: Number(fInactivity.toFixed(4)),
      quizStruggle: Number(fQuiz.toFixed(4)),
      videoDropoff: Number(fVideo.toFixed(4)),
      synergyBoost: Number(synergyBoost.toFixed(4)),
    },
    riskReasonsVi: reasonsVi.slice(0, 3),
  };
}

/**
 * Tính toán nhanh hàng loạt điểm rủi ro bỏ học, lý do giải thích & ngày hoạt động thực tế gần nhất
 * cho danh sách `enrollments` (dùng cho cả Giảng viên `/teach` lẫn Quản trị `/admin`).
 */
export function computeBatchEnrollmentRiskSnapshots(params: {
  enrollmentsList: Array<typeof enrollments.$inferSelect>;
  sessionsList: Array<typeof classSessions.$inferSelect>;
  progressList: Array<typeof sessionProgress.$inferSelect>;
  assessmentsList: Array<typeof assessments.$inferSelect>;
  attemptsList: Array<typeof assessmentAttempts.$inferSelect>;
  accountsList?: Array<Pick<typeof accounts.$inferSelect, 'id' | 'lastLoginAt'>>;
  chatSessionsList?: Array<
    Pick<typeof chatSessions.$inferSelect, 'id' | 'accountId' | 'cohortId' | 'sessionId'>
  >;
  chatMessagesList?: Array<
    Pick<typeof chatMessages.$inferSelect, 'chatSessionId' | 'role' | 'createdAt'>
  >;
  passScorePct?: number;
  now?: Date;
  persistDiffs?: boolean;
}): Map<number, DropoutRiskEvaluation> {
  const now = params.now ?? new Date();
  const nowMs = now.getTime();
  const passScorePct = params.passScorePct ?? 70;

  const accountLoginMap = new Map<number, Date>();
  for (const acc of params.accountsList ?? []) {
    if (acc.lastLoginAt) {
      accountLoginMap.set(acc.id, new Date(acc.lastLoginAt));
    }
  }

  const chatSessionById = new Map(
    (params.chatSessionsList ?? []).map((cs) => [cs.id, cs])
  );
  const latestTutorMsgByAccountCohort = new Map<string, number>();
  const sessionCohortMap = new Map(params.sessionsList.map((s) => [s.id, s.cohortId]));

  for (const msg of params.chatMessagesList ?? []) {
    if (msg.role !== 'user') continue;
    const cs = chatSessionById.get(msg.chatSessionId);
    if (!cs) continue;
    const resolvedCohortId =
      cs.cohortId ?? (cs.sessionId ? sessionCohortMap.get(cs.sessionId) : undefined);
    if (!resolvedCohortId) continue;
    const key = `${cs.accountId}:${resolvedCohortId}`;
    const ts = new Date(msg.createdAt).getTime();
    const prev = latestTutorMsgByAccountCohort.get(key) ?? 0;
    if (ts > prev) latestTutorMsgByAccountCohort.set(key, ts);
  }

  const sessionsByCohort = new Map<number, Array<typeof classSessions.$inferSelect>>();
  for (const s of params.sessionsList) {
    const arr = sessionsByCohort.get(s.cohortId) ?? [];
    arr.push(s);
    sessionsByCohort.set(s.cohortId, arr);
  }

  const assessmentsByCohort = new Map<number, Array<typeof assessments.$inferSelect>>();
  for (const a of params.assessmentsList) {
    const arr = assessmentsByCohort.get(a.cohortId) ?? [];
    arr.push(a);
    assessmentsByCohort.set(a.cohortId, arr);
  }

  const outMap = new Map<number, DropoutRiskEvaluation>();
  const pendingDbUpdates: Array<{
    id: number;
    dropoutRiskScore: number;
    riskLevel: DropoutRiskLevel;
  }> = [];

  for (const enr of params.enrollmentsList) {
    const cSessions = (sessionsByCohort.get(enr.cohortId) ?? []).sort(
      (a, b) => a.sessionOrder - b.sessionOrder
    );
    const cSessionIds = new Set(cSessions.map((s) => s.id));
    const cAssessments = assessmentsByCohort.get(enr.cohortId) ?? [];
    const cAssessmentMap = new Map(cAssessments.map((a) => [a.id, a]));

    const replayReadySessionsCount = cSessions.filter(
      (s) => s.status === 'REPLAY_READY' && Boolean((s.videoR2Key || '').trim())
    ).length;

    const stuProgress = params.progressList.filter(
      (p) => p.accountId === enr.accountId && cSessionIds.has(p.sessionId)
    );
    const stuProgMap = new Map(stuProgress.map((p) => [p.sessionId, p]));

    const stuAttempts = params.attemptsList.filter(
      (a) =>
        a.accountId === enr.accountId &&
        cAssessmentMap.has(a.assessmentId) &&
        a.submittedAt !== null
    );

    let completedSessionsCount = 0;
    let earlyPauseCount = 0;
    let startedUncompletedCount = 0;
    let pausedVideoLabel: string | null = null;

    for (const sess of cSessions) {
      const prog = stuProgMap.get(sess.id);
      const sessQuiz = cAssessments.find((q) => q.sessionId === sess.id);
      const passedQuiz = sessQuiz
        ? stuAttempts.some((att) => att.assessmentId === sessQuiz.id && att.isPassed)
        : false;
      const isCompleted = Boolean(prog?.isCompleted || passedQuiz);

      if (isCompleted) {
        completedSessionsCount += 1;
      } else if (prog) {
        const watched = Math.max(prog.maxWatchedSec ?? 0, prog.lastPositionSec ?? 0);
        const dur = Math.max(300, sess.durationSeconds || 5400);
        if (watched > 0) {
          startedUncompletedCount += 1;
          if (watched / dur < 0.4) {
            earlyPauseCount += 1;
            if (!pausedVideoLabel) {
              pausedVideoLabel = `Buổi ${sess.sessionOrder} [${formatMmSs(prog.lastPositionSec || watched)}]`;
            }
          }
        }
      }
    }

    // Thống kê lượt trượt bài kiểm tra và bài kiểm tra chưa vượt qua
    let failedAttemptsCount = 0;
    for (const att of stuAttempts) {
      if (!att.isPassed) failedAttemptsCount += 1;
    }

    let bestFailedQuizScorePct: number | null = null;
    let strugglingQuizLabel: string | null = null;
    for (const q of cAssessments) {
      const qAttempts = stuAttempts.filter((att) => att.assessmentId === q.id);
      if (qAttempts.length === 0) continue;
      const passedAny = qAttempts.some((att) => att.isPassed);
      if (passedAny) continue;
      const bestScore = Math.max(...qAttempts.map((att) => Number(att.scorePct ?? 0)));
      if (bestFailedQuizScorePct === null || bestScore < bestFailedQuizScorePct) {
        bestFailedQuizScorePct = bestScore;
        const sess = q.sessionId ? cSessions.find((s) => s.id === q.sessionId) : undefined;
        strugglingQuizLabel = sess
          ? `Buổi ${sess.sessionOrder} (${Math.round(bestScore)}%)`
          : `Cuối khóa (${Math.round(bestScore)}%)`;
      }
    }

    // Ngày hoạt động thực tế gần nhất trên đa nguồn dữ liệu
    const enrolledMs = enr.enrolledAt ? new Date(enr.enrolledAt).getTime() : nowMs;
    const candidateActivityMs: number[] = [enrolledMs];
    const lastLogin = accountLoginMap.get(enr.accountId);
    if (lastLogin) candidateActivityMs.push(lastLogin.getTime());
    const tutorTs = latestTutorMsgByAccountCohort.get(`${enr.accountId}:${enr.cohortId}`);
    if (tutorTs) candidateActivityMs.push(tutorTs);
    for (const p of stuProgress) {
      if (p.lastActivityAt) candidateActivityMs.push(new Date(p.lastActivityAt).getTime());
    }
    for (const a of stuAttempts) {
      if (a.submittedAt) candidateActivityMs.push(new Date(a.submittedAt).getTime());
    }

    const latestMs = Math.max(...candidateActivityMs);
    const lastActivityAt = new Date(latestMs);
    const daysSinceLastActivity = Math.max(0, (nowMs - latestMs) / (86400 * 1000));
    const daysSinceEnrolled = Math.max(0, (nowMs - enrolledMs) / (86400 * 1000));

    const evalRes = evaluateDropoutRiskDeterministic({
      enrollmentId: String(enr.id),
      status: enr.status,
      finalExamPassed: enr.finalExamPassed,
      totalSessionsCount: Math.max(1, cSessions.length),
      replayReadySessionsCount,
      completedSessionsCount,
      daysSinceLastActivity,
      daysSinceEnrolled,
      failedQuizAttemptsCount: failedAttemptsCount,
      totalQuizAttemptsCount: stuAttempts.length,
      bestFailedQuizScorePct,
      passScorePct,
      uncompletedSessionsWithEarlyPauseCount: earlyPauseCount,
      startedUncompletedSessionsCount: startedUncompletedCount,
      strugglingQuizLabel,
      pausedVideoLabel,
    });

    outMap.set(enr.id, {
      ...evalRes,
      lastActivityAt,
    });

    if (
      params.persistDiffs &&
      (Math.abs((enr.dropoutRiskScore ?? 0) - evalRes.dropoutRiskScore) >= 0.01 ||
        enr.riskLevel !== evalRes.riskLevel)
    ) {
      pendingDbUpdates.push({
        id: enr.id,
        dropoutRiskScore: evalRes.dropoutRiskScore,
        riskLevel: evalRes.riskLevel,
      });
    }
  }

  if (pendingDbUpdates.length > 0) {
    void Promise.all(
      pendingDbUpdates.map((upd) =>
        db
          .update(enrollments)
          .set({
            dropoutRiskScore: upd.dropoutRiskScore,
            riskLevel: upd.riskLevel,
          })
          .where(eq(enrollments.id, upd.id))
      )
    ).catch((err) => {
      logger.warn({ err }, 'Background sync of enrollment dropout risk failed');
    });
  }

  return outMap;
}

/**
 * Tính toán lại điểm nguy cơ bỏ học thời gian thực cho 1 học viên trong 1 lớp (hoặc theo `enrollmentId`),
 * gọi ưu tiên qua dịch vụ Python AI (`scoreEnrollmentsDropoutRisk`) kèm đối chiếu dự phòng tại chỗ,
 * và lưu trực tiếp vào bảng `enrollments`.
 */
export async function recomputeAndPersistCohortEnrollmentRisk(params: {
  accountId: number;
  cohortId: number;
  correlationId?: string;
}): Promise<DropoutRiskEvaluation | null> {
  const [enr] = await db
    .select()
    .from(enrollments)
    .where(
      and(
        eq(enrollments.accountId, params.accountId),
        eq(enrollments.cohortId, params.cohortId)
      )
    )
    .limit(1);

  if (!enr) return null;

  const [policy, [acc], cSessions, stuProgress, cAssessments, chatSessRows] = await Promise.all([
    getAcademicCompletionPolicy(),
    db
      .select({ id: accounts.id, lastLoginAt: accounts.lastLoginAt })
      .from(accounts)
      .where(eq(accounts.id, params.accountId))
      .limit(1),
    db.select().from(classSessions).where(eq(classSessions.cohortId, params.cohortId)),
    db.select().from(sessionProgress).where(eq(sessionProgress.accountId, params.accountId)),
    db.select().from(assessments).where(eq(assessments.cohortId, params.cohortId)),
    db
      .select({
        id: chatSessions.id,
        accountId: chatSessions.accountId,
        cohortId: chatSessions.cohortId,
        sessionId: chatSessions.sessionId,
      })
      .from(chatSessions)
      .where(eq(chatSessions.accountId, params.accountId)),
  ]);

  const cAssIds = cAssessments.map((a) => a.id);
  const chatSessIds = chatSessRows.map((c) => c.id);

  const [stuAttempts, userMsgs] = await Promise.all([
    cAssIds.length > 0
      ? db
          .select()
          .from(assessmentAttempts)
          .where(
            and(
              eq(assessmentAttempts.accountId, params.accountId),
              inArray(assessmentAttempts.assessmentId, cAssIds)
            )
          )
      : Promise.resolve([]),
    chatSessIds.length > 0
      ? db
          .select({
            chatSessionId: chatMessages.chatSessionId,
            role: chatMessages.role,
            createdAt: chatMessages.createdAt,
          })
          .from(chatMessages)
          .where(inArray(chatMessages.chatSessionId, chatSessIds))
      : Promise.resolve([]),
  ]);

  const snapshotMap = computeBatchEnrollmentRiskSnapshots({
    enrollmentsList: [enr],
    sessionsList: cSessions,
    progressList: stuProgress,
    assessmentsList: cAssessments,
    attemptsList: stuAttempts,
    accountsList: acc ? [acc] : [],
    chatSessionsList: chatSessRows,
    chatMessagesList: userMsgs,
    passScorePct: policy.sessionQuizPassPct,
    persistDiffs: false,
  });

  const localEval = snapshotMap.get(enr.id);
  if (!localEval) return null;

  let finalScore = localEval.dropoutRiskScore;
  let finalLevel = localEval.riskLevel;
  let finalReasons = localEval.riskReasonsVi;
  let finalBreakdown = localEval.featureBreakdown;

  // Đồng bộ qua Python AI Microservice nếu đang sẵn sàng
  try {
    const replayReady = cSessions.filter(
      (s) => s.status === 'REPLAY_READY' && Boolean((s.videoR2Key || '').trim())
    ).length;
    const completedCount = cSessions.filter((s) => {
      const p = stuProgress.find((pr) => pr.sessionId === s.id);
      const q = cAssessments.find((as) => as.sessionId === s.id);
      const passedQ = q
        ? stuAttempts.some((att) => att.assessmentId === q.id && att.isPassed)
        : false;
      return Boolean(p?.isCompleted || passedQ);
    }).length;
    const submittedAtts = stuAttempts.filter((a) => a.submittedAt !== null);
    const failedCount = submittedAtts.filter((a) => !a.isPassed).length;
    const nowMs = Date.now();
    const daysSinceLastActivity = Math.max(
      0,
      (nowMs - localEval.lastActivityAt.getTime()) / (86400 * 1000)
    );
    const daysSinceEnrolled = Math.max(
      0,
      (nowMs - new Date(enr.enrolledAt).getTime()) / (86400 * 1000)
    );

    let earlyPauseCnt = 0;
    let startedUncompletedCnt = 0;
    for (const s of cSessions) {
      const p = stuProgress.find((pr) => pr.sessionId === s.id);
      if (!p || p.isCompleted) continue;
      const watched = Math.max(p.maxWatchedSec ?? 0, p.lastPositionSec ?? 0);
      const dur = Math.max(300, s.durationSeconds || 5400);
      if (watched > 0) {
        startedUncompletedCnt += 1;
        if (watched / dur < 0.4) earlyPauseCnt += 1;
      }
    }

    let bestFailedPct: number | null = null;
    for (const q of cAssessments) {
      const qAtts = submittedAtts.filter((a) => a.assessmentId === q.id);
      if (qAtts.length === 0 || qAtts.some((a) => a.isPassed)) continue;
      const best = Math.max(...qAtts.map((a) => Number(a.scorePct ?? 0)));
      if (bestFailedPct === null || best < bestFailedPct) bestFailedPct = best;
    }

    const aiResp = await aiServiceClient.scoreEnrollmentsDropoutRisk(
      [
        {
          enrollmentId: String(enr.id),
          status: enr.status,
          finalExamPassed: enr.finalExamPassed,
          totalSessionsCount: Math.max(1, cSessions.length),
          replayReadySessionsCount: replayReady,
          completedSessionsCount: completedCount,
          daysSinceLastActivity,
          daysSinceEnrolled,
          failedQuizAttemptsCount: failedCount,
          totalQuizAttemptsCount: submittedAtts.length,
          bestFailedQuizScorePct: bestFailedPct,
          passScorePct: policy.sessionQuizPassPct,
          uncompletedSessionsWithEarlyPauseCount: earlyPauseCnt,
          startedUncompletedSessionsCount: startedUncompletedCnt,
        },
      ],
      params.correlationId
    );
    const pred = aiResp.predictions?.[0];
    if (pred) {
      finalScore = pred.dropoutRiskScore;
      finalLevel = pred.riskLevel;
      if (Array.isArray(pred.riskReasonsVi) && pred.riskReasonsVi.length > 0) {
        finalReasons = pred.riskReasonsVi;
      }
      if (pred.featureBreakdown) {
        finalBreakdown = pred.featureBreakdown;
      }
    }
  } catch {
    // Fallback sang bộ tính chuẩn hóa cục bộ (cùng công thức toán học 100%)
  }

  await db
    .update(enrollments)
    .set({
      dropoutRiskScore: finalScore,
      riskLevel: finalLevel,
    })
    .where(eq(enrollments.id, enr.id));

  return {
    enrollmentId: String(enr.id),
    dropoutRiskScore: finalScore,
    riskLevel: finalLevel,
    featureBreakdown: finalBreakdown,
    riskReasonsVi: finalReasons,
    lastActivityAt: localEval.lastActivityAt,
  };
}

/**
 * Khép kín vòng đời đo lường hiệu quả nhắc học AI (`notifications.acted_at`):
 *   - Nếu truyền `notificationId`: đánh dấu đã đọc + đã hành động (`acted_at`) trực tiếp cho thông báo đó.
 *   - Nếu không truyền `notificationId`: tự động quy đổi chuyển đổi (`48-Hour Attribution Window`) cho mọi thông báo
 *     `AI_STUDY_REMINDER` chưa hành động được gửi tới học viên trong vòng 48 giờ qua (ưu tiên cùng `cohortId`).
 */
export async function attributeReminderActedForStudent(params: {
  accountId: number;
  notificationId?: number;
  cohortId?: number;
  sessionId?: number;
  triggerSource: 'NOTIFICATION_CLICK' | 'VIDEO_RESUME_48H' | 'QUIZ_SUBMIT_48H';
}): Promise<{ attributedCount: number; actedAtIso: string; notificationIds: string[] }> {
  const now = new Date();
  const actedIds: number[] = [];

  if (params.notificationId && Number.isFinite(params.notificationId)) {
    const [target] = await db
      .select()
      .from(notifications)
      .where(
        and(
          eq(notifications.id, params.notificationId),
          eq(notifications.recipientId, params.accountId)
        )
      )
      .limit(1);

    if (target) {
      await db
        .update(notifications)
        .set({
          isRead: true,
          readAt: target.readAt ?? now,
          actedAt: target.actedAt ?? now,
        })
        .where(eq(notifications.id, target.id));
      actedIds.push(target.id);

      const meta = (target.metadata || {}) as { cohortId?: number | string };
      const resolvedCohortId =
        params.cohortId ?? (meta.cohortId ? Number(meta.cohortId) : undefined);

      await recordLearnerInteraction({
        accountId: params.accountId,
        interactionType: 'REMINDER_ACTED',
        cohortId: resolvedCohortId && Number.isFinite(resolvedCohortId) ? resolvedCohortId : null,
        sessionId: params.sessionId ?? null,
        weight: 2.2,
        metadata: {
          notificationId: target.id,
          notificationType: target.type,
          triggerSource: params.triggerSource,
        },
      });
    }
  } else {
    const cutoff48h = new Date(now.getTime() - 48 * 3600 * 1000);
    const candidates = await db
      .select()
      .from(notifications)
      .where(
        and(
          eq(notifications.recipientId, params.accountId),
          eq(notifications.type, 'AI_STUDY_REMINDER'),
          isNull(notifications.actedAt),
          gte(notifications.createdAt, cutoff48h)
        )
      )
      .orderBy(desc(notifications.createdAt));

    const matched = candidates.filter((n) => {
      if (!params.cohortId) return true;
      const meta = (n.metadata || {}) as { cohortId?: number | string };
      if (!meta.cohortId) return true;
      return Number(meta.cohortId) === params.cohortId;
    });

    if (matched.length > 0) {
      const ids = matched.map((m) => m.id);
      for (const item of matched) {
        await db
          .update(notifications)
          .set({
            isRead: true,
            readAt: item.readAt ?? now,
            actedAt: now,
          })
          .where(eq(notifications.id, item.id));
      }
      actedIds.push(...ids);

      await recordLearnerInteraction({
        accountId: params.accountId,
        interactionType: 'REMINDER_ACTED',
        cohortId: params.cohortId ?? null,
        sessionId: params.sessionId ?? null,
        weight: 2.5,
        metadata: {
          notificationIds: ids,
          triggerSource: params.triggerSource,
          attributionWindowHours: 48,
        },
      });
    }
  }

  return {
    attributedCount: actedIds.length,
    actedAtIso: now.toISOString(),
    notificationIds: actedIds.map(String),
  };
}

/**
 * Sinh Lộ trình Ôn tập & Đề xuất Hoạt động Học tập Cá nhân hóa cho Học viên (`GET /api/v1/me/study-recommendations`).
 */
export async function getPersonalizedStudyPlan(
  accountId: number
): Promise<PersonalizedStudyPlanResponse> {
  const [policy, myEnrollRows, mySkillRows, allSkillsRows] = await Promise.all([
    getAcademicCompletionPolicy(),
    db
      .select({
        enrollment: enrollments,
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
    db
      .select()
      .from(studentSkillStates)
      .where(eq(studentSkillStates.accountId, accountId)),
    db.select().from(skills),
  ]);

  if (myEnrollRows.length === 0) {
    return {
      generatedAt: new Date().toISOString(),
      summary: {
        totalActivities: 0,
        remedialCount: 0,
        resumeVideoCount: 0,
        milestoneCount: 0,
        weakSkillsCount: 0,
        highestRiskLevel: 'LOW',
        activeCohortsCount: 0,
      },
      activities: [],
    };
  }

  const skillById = new Map(allSkillsRows.map((s) => [s.id, s]));
  const studentSkillById = new Map(
    mySkillRows.map((st) => [st.skillId, normalizeMasteryScore(st.masteryScore)])
  );
  const weakSkillIds = new Set(
    mySkillRows
      .filter((st) => normalizeMasteryScore(st.masteryScore) < 70)
      .map((st) => st.skillId)
  );

  const cohortIds = myEnrollRows.map((r) => r.cohort.id);
  const courseIds = Array.from(new Set(myEnrollRows.map((r) => r.course.id)));

  const [allCohortSessions, myProgressRows, allCohortAssessments, cSkillsRows, allChunks] =
    await Promise.all([
      db
        .select()
        .from(classSessions)
        .where(inArray(classSessions.cohortId, cohortIds))
        .orderBy(asc(classSessions.sessionOrder)),
      db.select().from(sessionProgress).where(eq(sessionProgress.accountId, accountId)),
      db.select().from(assessments).where(inArray(assessments.cohortId, cohortIds)),
      db.select().from(courseSkills).where(inArray(courseSkills.courseId, courseIds)),
      db
        .select({
          id: knowledgeChunks.id,
          sessionId: knowledgeChunks.sessionId,
          sourceType: knowledgeChunks.sourceType,
          startSec: knowledgeChunks.startSec,
          endSec: knowledgeChunks.endSec,
          pageNumber: knowledgeChunks.pageNumber,
          content: knowledgeChunks.content,
        })
        .from(knowledgeChunks)
        .where(inArray(knowledgeChunks.cohortId, cohortIds))
        .orderBy(asc(knowledgeChunks.chunkIndex)),
    ]);

  const assessmentIds = allCohortAssessments.map((a) => a.id);
  const [myAttempts, allAssessmentItems] = await Promise.all([
    assessmentIds.length > 0
      ? db
          .select()
          .from(assessmentAttempts)
          .where(
            and(
              eq(assessmentAttempts.accountId, accountId),
              inArray(assessmentAttempts.assessmentId, assessmentIds)
            )
          )
          .orderBy(desc(assessmentAttempts.submittedAt), desc(assessmentAttempts.scorePct))
      : Promise.resolve([]),
    assessmentIds.length > 0
      ? db
          .select()
          .from(assessmentItems)
          .where(inArray(assessmentItems.assessmentId, assessmentIds))
          .orderBy(asc(assessmentItems.itemOrder))
      : Promise.resolve([]),
  ]);

  const attemptIds = myAttempts.map((a) => a.id);
  const mySubAnswers =
    attemptIds.length > 0
      ? await db
          .select()
          .from(submissionAnswers)
          .where(inArray(submissionAnswers.attemptId, attemptIds))
      : [];

  const riskSnapshots = computeBatchEnrollmentRiskSnapshots({
    enrollmentsList: myEnrollRows.map((r) => r.enrollment),
    sessionsList: allCohortSessions,
    progressList: myProgressRows,
    assessmentsList: allCohortAssessments,
    attemptsList: myAttempts,
    passScorePct: policy.sessionQuizPassPct,
    persistDiffs: true,
  });

  const remedialActivities: PersonalizedStudyActivityItem[] = [];
  const resumeActivities: PersonalizedStudyActivityItem[] = [];
  const milestoneActivities: PersonalizedStudyActivityItem[] = [];
  const coveredSessionIdsForRemedial = new Set<number>();

  let highestRisk: DropoutRiskLevel = 'LOW';
  for (const snap of riskSnapshots.values()) {
    if (snap.riskLevel === 'HIGH') highestRisk = 'HIGH';
    else if (snap.riskLevel === 'MEDIUM' && highestRisk === 'LOW') highestRisk = 'MEDIUM';
  }

  for (const { enrollment, cohort, course } of myEnrollRows) {
    const cSessions = allCohortSessions
      .filter((s) => s.cohortId === cohort.id)
      .sort((a, b) => a.sessionOrder - b.sessionOrder);
    const cAssessments = allCohortAssessments.filter((a) => a.cohortId === cohort.id);

    // -------------------------------------------------------------------------
    // PRIORITY 1: REMEDIAL_REVIEW — Bài kiểm tra chưa đạt hoặc câu làm sai / kỹ năng < 70
    // -------------------------------------------------------------------------
    for (const sess of cSessions) {
      const sessQuiz = cAssessments.find((a) => a.sessionId === sess.id);
      if (!sessQuiz) continue;

      const sessAttempts = myAttempts.filter(
        (att) => att.assessmentId === sessQuiz.id && att.submittedAt !== null
      );
      const sessItems = allAssessmentItems.filter((it) => it.assessmentId === sessQuiz.id);
      const sessChunks = allChunks.filter((ch) => ch.sessionId === sess.id);

      const latestAttempt = sessAttempts[0];
      const bestAttempt =
        sessAttempts.length > 0
          ? sessAttempts.reduce((best, cur) =>
              Number(cur.scorePct ?? 0) > Number(best.scorePct ?? 0) ? cur : best
            )
          : undefined;

      const passThreshold = sessQuiz.passScorePct ?? policy.sessionQuizPassPct;
      const bestScorePct =
        bestAttempt?.scorePct !== null && bestAttempt?.scorePct !== undefined
          ? Math.round(Number(bestAttempt.scorePct))
          : null;
      const isQuizUnpassed =
        Boolean(bestAttempt) && !bestAttempt?.isPassed && (bestScorePct ?? 0) < passThreshold;

      // Tìm kỹ năng yếu gắn với các câu hỏi của buổi này
      const weakItemInSession = sessItems.find((it) => weakSkillIds.has(it.skillId));
      const hasPartialScoreMistakes =
        Boolean(bestAttempt) && bestScorePct !== null && bestScorePct < 90;

      if (!isQuizUnpassed && !(weakItemInSession && hasPartialScoreMistakes)) {
        continue;
      }

      // Trích xuất chính xác câu sai từ `remedialRecommendations` hoặc `submissionAnswers` hoặc `assessmentItems`
      const storedRemedials = Array.isArray(latestAttempt?.remedialRecommendations)
        ? (latestAttempt!.remedialRecommendations as Array<Record<string, unknown>>)
        : [];
      const wrongAnswerRows = latestAttempt
        ? mySubAnswers.filter(
            (ans) => ans.attemptId === latestAttempt.id && ans.isCorrect === false
          )
        : [];

      let jumpSec = 180;
      let timestampLabel = '03:00 – 04:00';
      let slideLabel = '';
      let missedPromptPreview = '';
      let targetSkillId: number | undefined = weakItemInSession?.skillId ?? sessItems[0]?.skillId;
      let wrongCount = storedRemedials.length || wrongAnswerRows.length;

      if (storedRemedials.length > 0) {
        const firstRem = storedRemedials[0]!;
        if (typeof firstRem.reviewJumpSec === 'number') {
          jumpSec = Math.max(0, Math.floor(firstRem.reviewJumpSec));
        }
        if (typeof firstRem.reviewTimestampLabel === 'string' && firstRem.reviewTimestampLabel) {
          timestampLabel = firstRem.reviewTimestampLabel;
        } else {
          timestampLabel = `${formatMmSs(jumpSec)} – ${formatMmSs(jumpSec + 75)}`;
        }
        if (typeof firstRem.slideLabel === 'string') slideLabel = firstRem.slideLabel;
        if (typeof firstRem.prompt === 'string') missedPromptPreview = firstRem.prompt;
        if (typeof firstRem.skillId === 'number') targetSkillId = firstRem.skillId;
      } else if (wrongAnswerRows.length > 0) {
        const matchedItem = sessItems.find((it) => it.id === wrongAnswerRows[0]!.itemId);
        if (matchedItem) {
          const pCfg = (matchedItem.promptConfig || {}) as {
            prompt?: string;
            question?: string;
            slideLabel?: string;
          };
          const gCfg = (matchedItem.gradingConfig || {}) as {
            reviewJumpSec?: number;
            reviewTimestampLabel?: string;
          };
          targetSkillId = matchedItem.skillId;
          missedPromptPreview = pCfg.prompt || pCfg.question || '';
          slideLabel = pCfg.slideLabel || '';
          jumpSec = typeof gCfg.reviewJumpSec === 'number' ? gCfg.reviewJumpSec : 180;
          timestampLabel =
            gCfg.reviewTimestampLabel || `${formatMmSs(jumpSec)} – ${formatMmSs(jumpSec + 75)}`;
        }
      } else if (sessItems.length > 0) {
        // Bản ghi seed chưa có chi tiết từng câu -> trích trực tiếp từ item trọng tâm + học liệu buổi học
        const refItem = weakItemInSession ?? sessItems[0]!;
        const pCfg = (refItem.promptConfig || {}) as {
          prompt?: string;
          question?: string;
          slideLabel?: string;
        };
        const gCfg = (refItem.gradingConfig || {}) as {
          reviewJumpSec?: number;
          reviewTimestampLabel?: string;
        };
        targetSkillId = refItem.skillId;
        missedPromptPreview = pCfg.prompt || pCfg.question || '';
        slideLabel = pCfg.slideLabel || '';
        if (typeof gCfg.reviewJumpSec === 'number') {
          jumpSec = gCfg.reviewJumpSec;
          timestampLabel =
            gCfg.reviewTimestampLabel || `${formatMmSs(jumpSec)} – ${formatMmSs(jumpSec + 75)}`;
        } else {
          const videoChunk = sessChunks.find(
            (c) => c.sourceType === 'VIDEO_TRANSCRIPT' && typeof c.startSec === 'number'
          );
          if (videoChunk && typeof videoChunk.startSec === 'number') {
            jumpSec = videoChunk.startSec;
            const endSec = videoChunk.endSec ?? jumpSec + 75;
            timestampLabel = `${formatMmSs(jumpSec)} – ${formatMmSs(endSec)}`;
          }
        }
        if (bestScorePct !== null && sessItems.length > 0) {
          wrongCount = Math.max(
            1,
            Math.round(((100 - bestScorePct) / 100) * sessItems.length)
          );
        }
      }

      if (!slideLabel) {
        const docChunk = sessChunks.find(
          (c) => c.pageNumber !== null && c.pageNumber !== undefined && c.pageNumber > 0
        );
        slideLabel = docChunk?.pageNumber ? `Tài liệu PDF Trang ${docChunk.pageNumber}` : `Slide Buổi ${sess.sessionOrder}`;
      }

      const sk = targetSkillId ? skillById.get(targetSkillId) : undefined;
      const currentSkillScore = targetSkillId
        ? (studentSkillById.get(targetSkillId) ?? bestScorePct ?? 45)
        : undefined;

      coveredSessionIdsForRemedial.add(sess.id);
      remedialActivities.push({
        id: `remedial-${cohort.id}-${sess.id}`,
        type: 'REMEDIAL_REVIEW',
        priorityOrder: 1,
        urgencyBadgeVi: isQuizUnpassed ? 'Ưu tiên số 1 · Cần ôn tập ngay' : 'Củng cố kỹ năng dưới chuẩn',
        cohortId: String(cohort.id),
        cohortCode: cohort.code,
        courseTitle: course.title,
        sessionId: String(sess.id),
        sessionOrder: sess.sessionOrder,
        sessionTitle: sess.title,
        assessmentId: String(sessQuiz.id),
        headlineVi: `Ôn lại Buổi ${sess.sessionOrder}: ${sess.title}`,
        reasonVi: isQuizUnpassed
          ? `Bạn đạt ${bestScorePct ?? 0}% ở Quiz Buổi ${sess.sessionOrder} (cần tối thiểu ${passThreshold}%${wrongCount > 0 ? `, nhầm ${wrongCount} câu` : ''}). Xem lại đoạn giảng [${timestampLabel}] và ${slideLabel} rồi làm lại đề mở khóa nhé!`
          : `Kỹ năng ${sk?.name || 'trọng tâm'} hiện đạt ${currentSkillScore ?? 55}/100 (mục tiêu >= 70). Ôn nhanh đoạn [${timestampLabel}] để lấp lỗ hổng câu hỏi tình huống vừa nhầm.`,
        skillCode: sk?.code,
        skillName: sk?.name,
        currentSkillScore,
        targetSkillScore: 70,
        wrongQuestionsCount: wrongCount > 0 ? wrongCount : undefined,
        bestQuizScorePct: bestScorePct,
        missedPromptPreview: missedPromptPreview
          ? missedPromptPreview.slice(0, 140)
          : undefined,
        reviewJumpSec: jumpSec,
        reviewTimestampLabel: timestampLabel,
        slideLabel,
        estimatedMinutes: 15,
        primaryActionLabelVi: `Xem lại từ [${formatMmSs(jumpSec)}]`,
        primaryActionUrl: `/app/cohorts/${cohort.id}/sessions/${sess.id}?t=${jumpSec}`,
        secondaryActionLabelVi: 'Làm lại Quiz mở khóa',
        secondaryActionUrl: `/app/assessments/${sessQuiz.id}`,
      });
    }

    // Nếu còn kỹ năng yếu (< 70) thuộc khóa học nhưng chưa gắn với buổi trượt cụ thể ở trên -> ánh xạ vào buổi học tương ứng của khóa
    const courseSkillIds = new Set(
      cSkillsRows
        .filter((cs) => cs.courseId === course.id && cs.skillRole === 'LEARNING_OUTCOME')
        .map((cs) => cs.skillId)
    );
    for (const skId of weakSkillIds) {
      if (!courseSkillIds.has(skId)) continue;
      const sk = skillById.get(skId);
      if (!sk) continue;
      const alreadyCovered = remedialActivities.some(
        (act) => act.cohortId === String(cohort.id) && act.skillCode === sk.code
      );
      if (alreadyCovered) continue;

      // Tìm buổi có câu hỏi kiểm tra thuộc kỹ năng này
      const matchingItem = allAssessmentItems.find(
        (it) =>
          it.skillId === skId && cAssessments.some((ca) => ca.id === it.assessmentId && ca.sessionId)
      );
      const matchingQuiz = matchingItem
        ? cAssessments.find((ca) => ca.id === matchingItem.assessmentId)
        : undefined;
      const targetSess = matchingQuiz?.sessionId
        ? cSessions.find((s) => s.id === matchingQuiz.sessionId)
        : cSessions[0];

      if (!targetSess) continue;
      const gCfg = (matchingItem?.gradingConfig || {}) as {
        reviewJumpSec?: number;
        reviewTimestampLabel?: string;
      };
      const pCfg = (matchingItem?.promptConfig || {}) as { slideLabel?: string };
      const jumpSec = typeof gCfg.reviewJumpSec === 'number' ? gCfg.reviewJumpSec : 120;
      const tsLabel =
        gCfg.reviewTimestampLabel || `${formatMmSs(jumpSec)} – ${formatMmSs(jumpSec + 75)}`;
      const curScore = studentSkillById.get(skId) ?? 50;

      remedialActivities.push({
        id: `remedial-skill-${cohort.id}-${sk.id}`,
        type: 'REMEDIAL_REVIEW',
        priorityOrder: 1,
        urgencyBadgeVi: 'Bù đắp kỹ năng < 70 điểm',
        cohortId: String(cohort.id),
        cohortCode: cohort.code,
        courseTitle: course.title,
        sessionId: String(targetSess.id),
        sessionOrder: targetSess.sessionOrder,
        sessionTitle: targetSess.title,
        assessmentId: matchingQuiz ? String(matchingQuiz.id) : undefined,
        headlineVi: `Nâng chuẩn kỹ năng ${sk.name} (Buổi ${targetSess.sessionOrder})`,
        reasonVi: `Chỉ số thành thạo ${sk.name} hiện ở mức ${curScore}/100. Hệ thống gợi ý xem lại đoạn giảng trọng tâm [${tsLabel}] tại Buổi ${targetSess.sessionOrder} để đạt ngưỡng vững vàng >= 70/100.`,
        skillCode: sk.code,
        skillName: sk.name,
        currentSkillScore: curScore,
        targetSkillScore: 70,
        reviewJumpSec: jumpSec,
        reviewTimestampLabel: tsLabel,
        slideLabel: pCfg.slideLabel || `Slide Buổi ${targetSess.sessionOrder}`,
        estimatedMinutes: 12,
        primaryActionLabelVi: `Ôn đoạn [${formatMmSs(jumpSec)}]`,
        primaryActionUrl: `/app/cohorts/${cohort.id}/sessions/${targetSess.id}?t=${jumpSec}`,
        ...(matchingQuiz
          ? {
              secondaryActionLabelVi: 'Luyện lại Quiz',
              secondaryActionUrl: `/app/assessments/${matchingQuiz.id}`,
            }
          : {}),
      });
    }

    if (enrollment.status === 'COMPLETED' || enrollment.finalExamPassed) {
      continue;
    }

    // -------------------------------------------------------------------------
    // PRIORITY 2: RESUME_VIDEO — Buổi học đang xem dở video (lastPositionSec >= 30 & chưa hoàn thành)
    // -------------------------------------------------------------------------
    const completedSessionIds = new Set<number>();
    for (const s of cSessions) {
      const p = myProgressRows.find((pr) => pr.sessionId === s.id);
      const sQuiz = cAssessments.find((a) => a.sessionId === s.id);
      const passedQ = sQuiz
        ? myAttempts.some((att) => att.assessmentId === sQuiz.id && att.isPassed)
        : false;
      if (p?.isCompleted || passedQ) completedSessionIds.add(s.id);
    }

    for (const sess of cSessions) {
      if (completedSessionIds.has(sess.id) || coveredSessionIdsForRemedial.has(sess.id)) continue;
      const prog = myProgressRows.find((pr) => pr.sessionId === sess.id);
      if (!prog || (prog.lastPositionSec ?? 0) < 30) continue;

      const posSec = prog.lastPositionSec;
      const durSec = Math.max(300, sess.durationSeconds || 5400);
      const watchedPct = Math.min(99, Math.round((posSec / durSec) * 100));
      const sessQuiz = cAssessments.find((a) => a.sessionId === sess.id);

      resumeActivities.push({
        id: `resume-${cohort.id}-${sess.id}`,
        type: 'RESUME_VIDEO',
        priorityOrder: 2,
        urgencyBadgeVi: `Đang xem dở (${watchedPct}%)`,
        cohortId: String(cohort.id),
        cohortCode: cohort.code,
        courseTitle: course.title,
        sessionId: String(sess.id),
        sessionOrder: sess.sessionOrder,
        sessionTitle: sess.title,
        assessmentId: sessQuiz ? String(sessQuiz.id) : undefined,
        headlineVi: `Học tiếp Buổi ${sess.sessionOrder}: ${sess.title}`,
        reasonVi: `Bạn đang tạm dừng bài giảng ở mốc [${formatMmSs(posSec)}] (${watchedPct}% thời lượng). Tiếp tục xem hết phần còn lại và hoàn thành Quiz mở khóa buổi kế tiếp.`,
        reviewJumpSec: posSec,
        reviewTimestampLabel: formatMmSs(posSec),
        estimatedMinutes: Math.max(10, Math.round(((durSec - posSec) / 60) * 0.5)),
        primaryActionLabelVi: `Xem tiếp từ [${formatMmSs(posSec)}]`,
        primaryActionUrl: `/app/cohorts/${cohort.id}/sessions/${sess.id}?t=${posSec}`,
        ...(sessQuiz
          ? {
              secondaryActionLabelVi: 'Vào làm Quiz buổi này',
              secondaryActionUrl: `/app/assessments/${sessQuiz.id}`,
            }
          : {}),
      });
    }

    // -------------------------------------------------------------------------
    // PRIORITY 3: NEXT_MILESTONE — Đủ điều kiện thi cuối khóa hoặc mở buổi tiếp theo
    // -------------------------------------------------------------------------
    const requiredSessionsCount = computeRequiredSessionsCount(
      cSessions.length,
      policy.requiredSessionCompletionPct
    );
    const finalExam = cAssessments.find((a) => a.purpose === 'FINAL_EXAM');

    if (
      cSessions.length > 0 &&
      completedSessionIds.size >= requiredSessionsCount &&
      finalExam &&
      !enrollment.finalExamPassed
    ) {
      milestoneActivities.push({
        id: `milestone-final-${cohort.id}`,
        type: 'NEXT_MILESTONE',
        priorityOrder: 3,
        urgencyBadgeVi: 'Đã mở khóa Thi cuối kỳ',
        cohortId: String(cohort.id),
        cohortCode: cohort.code,
        courseTitle: course.title,
        assessmentId: String(finalExam.id),
        headlineVi: `Thực hiện Kỳ thi Sát hạch Cuối khóa (${cohort.code})`,
        reasonVi: `Bạn đã hoàn thành ${completedSessionIds.size}/${cSessions.length} buổi học (đạt chuẩn mở khóa). Hãy bước vào bài thi cuối khóa để nhận Chứng chỉ số HMAC-SHA256.`,
        estimatedMinutes: finalExam.durationMinutes ?? policy.defaultFinalExamDurationMinutes,
        primaryActionLabelVi: 'Vào phòng Thi cuối khóa',
        primaryActionUrl: `/app/exams/${finalExam.id}/proctored`,
        secondaryActionLabelVi: 'Xem không gian lớp',
        secondaryActionUrl: `/app/cohorts/${cohort.id}`,
      });
    } else {
      const nextSession = cSessions.find(
        (s) =>
          !completedSessionIds.has(s.id) &&
          !coveredSessionIdsForRemedial.has(s.id) &&
          !resumeActivities.some((ra) => ra.sessionId === String(s.id)) &&
          (s.status === 'LIVE' ||
            (s.status === 'REPLAY_READY' && Boolean((s.videoR2Key || '').trim())))
      );

      if (nextSession) {
        const nextQuiz = cAssessments.find((a) => a.sessionId === nextSession.id);
        milestoneActivities.push({
          id: `milestone-next-${cohort.id}-${nextSession.id}`,
          type: 'NEXT_MILESTONE',
          priorityOrder: 3,
          urgencyBadgeVi:
            nextSession.status === 'LIVE' ? 'Đang diễn ra trực tuyến' : 'Bài học kế tiếp',
          cohortId: String(cohort.id),
          cohortCode: cohort.code,
          courseTitle: course.title,
          sessionId: String(nextSession.id),
          sessionOrder: nextSession.sessionOrder,
          sessionTitle: nextSession.title,
          assessmentId: nextQuiz ? String(nextQuiz.id) : undefined,
          headlineVi:
            nextSession.status === 'LIVE'
              ? `Vào lớp Live Buổi ${nextSession.sessionOrder}: ${nextSession.title}`
              : `Bắt đầu Buổi ${nextSession.sessionOrder}: ${nextSession.title}`,
          reasonVi:
            nextSession.status === 'LIVE'
              ? `Giảng viên đang phát sóng trực tiếp Buổi ${nextSession.sessionOrder} của lớp ${cohort.code}.`
              : `Bản ghi bài giảng & tài liệu PDF của Buổi ${nextSession.sessionOrder} đã sẵn sàng để bạn tiếp tục lộ trình (${completedSessionIds.size}/${cSessions.length} buổi đã hoàn thành).`,
          estimatedMinutes: 25,
          primaryActionLabelVi:
            nextSession.status === 'LIVE'
              ? 'Tham gia phòng Live ngay'
              : `Học Buổi ${nextSession.sessionOrder} ngay`,
          primaryActionUrl:
            nextSession.status === 'LIVE'
              ? `/live/${nextSession.id}`
              : `/app/cohorts/${cohort.id}/sessions/${nextSession.id}`,
        });
      }
    }
  }

  const allActivities = [
    ...remedialActivities,
    ...resumeActivities,
    ...milestoneActivities,
  ].slice(0, 6);

  return {
    generatedAt: new Date().toISOString(),
    summary: {
      totalActivities: allActivities.length,
      remedialCount: remedialActivities.length,
      resumeVideoCount: resumeActivities.length,
      milestoneCount: milestoneActivities.length,
      weakSkillsCount: weakSkillIds.size,
      highestRiskLevel: highestRisk,
      activeCohortsCount: myEnrollRows.filter((r) => r.enrollment.status === 'ACTIVE').length,
    },
    activities: allActivities,
  };
}
