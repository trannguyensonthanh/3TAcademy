/**
 * ============================================================================
 * TỆP: apps/api/src/integrations/studyReminder.service.ts
 * VAI TRÒ:
 *   Bộ máy Nhắc nhở Học tập Thông minh bằng AI (AI Study Reminder Engine & Scheduler):
 *   1. Chẩn đoán chính xác vấn đề thực tế của từng học viên trên DB:
 *      - `UPCOMING_LIVE_SESSION`: Buổi học trực tuyến sắp diễn ra trong ~60 phút tới.
 *      - `QUIZ_STRUGGLE`: Đã làm bài kiểm tra mở khóa nhưng trượt (`scorePct < 70%`), kẹt chưa qua bài.
 *      - `PAUSED_VIDEO`: Đang xem dở video bài giảng ở mốc `[MM:SS]` nhưng bỏ dở chưa hoàn thành.
 *      - `FINAL_EXAM_READY`: Đã hoàn thành đủ `6/6` buổi nhưng chưa vào phòng Thi sát hạch cuối khóa.
 *      - `BEHIND_COHORT_PACE`: Chậm tiến độ so với các buổi đã có bản ghi `REPLAY_READY` của lớp.
 *   2. Cá nhân hóa lời nhắn ấm áp, đúng trọng tâm bằng Gemini/Groq (`generateGeminiText`) kèm fallback ngữ cảnh mượt.
 *   3. Kiểm soát chống làm phiền (`Cooldown` dựa trên `enrollments.lastRemindedAt` + `Quiet Hours 07:30–21:30 VN` cho quét tự động).
 *   4. Phát đồng thời 2 kênh: Chuông Thông báo trên Web (`notifications` với `type = 'AI_STUDY_REMINDER'`)
 *      và Email HTML dễ thương qua Gmail miễn phí (`sendStudyReminderEmail` điều tiết `1 mail / 2 giây`).
 * ============================================================================
 */
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../db/index.js';
import {
  accounts,
  assessments,
  assessmentAttempts,
  classSessions,
  cohorts,
  courses,
  enrollments,
  notifications,
  sessionProgress,
  userProfiles,
} from '../db/schema/index.js';
import { formatScheduleLabels } from '../db/helpers.js';
import { env } from '../config/env.js';
import {
  computeRequiredSessionsCount,
  getAcademicCompletionPolicy,
} from '../config/academicPolicy.js';
import { logger } from '../config/logger.js';
import { generateGeminiText } from './ragAi.service.js';
import {
  sendStudyReminderEmail,
  type EmailSendResult,
  isGmailSmtpConfigured,
} from './mailer.service.js';
import { recomputeAndPersistCohortEnrollmentRisk } from './learningAnalytics.service.js';

export type StudyReminderReason =
  | 'UPCOMING_LIVE_SESSION'
  | 'QUIZ_STRUGGLE'
  | 'PAUSED_VIDEO'
  | 'FINAL_EXAM_READY'
  | 'BEHIND_COHORT_PACE';

export interface EnrollmentStudyDiagnosis {
  enrollmentId: number;
  accountId: number;
  studentEmail: string;
  studentName: string;
  cohortId: number;
  cohortCode: string;
  courseTitle: string;
  scheduleLabel: string;
  completedSessionsCount: number;
  totalSessionsCount: number;
  progressPercent: number;
  needsReminder: boolean;
  reason: StudyReminderReason;
  reasonBadge: string;
  targetSessionId?: number;
  targetSessionOrder?: number;
  targetSessionTitle?: string;
  resumePositionSec?: number;
  failedQuizBestScorePct?: number;
  actionPath: string;
  ctaLabel: string;
  defaultSubject: string;
  defaultHeadline: string;
  defaultBody: string;
}

function formatMmSs(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const mm = String(Math.floor(s / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function parseHhMmToMinutes(raw: string, fallbackMinutes: number): number {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec((raw || '').trim());
  if (!m) return fallbackMinutes;
  return Number(m[1]) * 60 + Number(m[2]);
}

export function isWithinVietnamQuietHours(
  now = new Date(),
  quietHoursStart = '21:30',
  quietHoursEnd = '07:30'
): boolean {
  // Múi giờ Việt Nam UTC+7: hỗ trợ cả khoảng qua đêm (VD 21:30 -> 07:30) và khoảng trong ngày
  const vnTimeMs = now.getTime() + 7 * 3600 * 1000;
  const vnDate = new Date(vnTimeMs);
  const minutesOfDay = vnDate.getUTCHours() * 60 + vnDate.getUTCMinutes();
  const startMin = parseHhMmToMinutes(quietHoursStart, 21 * 60 + 30);
  const endMin = parseHhMmToMinutes(quietHoursEnd, 7 * 60 + 30);
  if (startMin === endMin) return false;
  if (startMin > endMin) {
    return minutesOfDay > startMin || minutesOfDay < endMin;
  }
  return minutesOfDay >= startMin && minutesOfDay < endMin;
}

export function isInReminderCooldown(
  lastRemindedAt: Date | null | undefined,
  cooldownHours = env.REMINDER_COOLDOWN_HOURS,
  now = new Date()
): boolean {
  if (!lastRemindedAt) return false;
  const diffMs = now.getTime() - lastRemindedAt.getTime();
  return diffMs < cooldownHours * 3600 * 1000;
}

/**
 * Phân tích trạng thái học tập thực tế của 1 bản ghi `enrollment` để tìm điểm đang kẹt hoặc buổi sắp học.
 */
export async function diagnoseEnrollmentStudyState(
  enrollmentId: number,
  now = new Date()
): Promise<EnrollmentStudyDiagnosis | null> {
  const [enrRow] = await db
    .select({
      enrollment: enrollments,
      account: accounts,
      cohort: cohorts,
      course: courses,
    })
    .from(enrollments)
    .innerJoin(accounts, eq(enrollments.accountId, accounts.id))
    .innerJoin(cohorts, eq(enrollments.cohortId, cohorts.id))
    .innerJoin(courses, eq(cohorts.courseId, courses.id))
    .where(eq(enrollments.id, enrollmentId))
    .limit(1);

  if (!enrRow) return null;

  const { enrollment, account, cohort, course } = enrRow;
  const [profile] = await db
    .select()
    .from(userProfiles)
    .where(eq(userProfiles.accountId, account.id))
    .limit(1);

  const studentName =
    profile?.fullName?.trim() || account.email.split('@')[0] || 'bạn';
  const scheduleLabel = formatScheduleLabels(cohort.scheduleSlots || []).scheduleLabel;

  const [sessions, progressRows, cohortQuizzes] = await Promise.all([
    db
      .select()
      .from(classSessions)
      .where(eq(classSessions.cohortId, cohort.id))
      .orderBy(asc(classSessions.sessionOrder)),
    db
      .select()
      .from(sessionProgress)
      .where(eq(sessionProgress.accountId, account.id)),
    db
      .select()
      .from(assessments)
      .where(eq(assessments.cohortId, cohort.id)),
  ]);

  const sessIdSet = new Set(sessions.map((s) => s.id));
  const mySessProgress = new Map(
    progressRows.filter((p) => sessIdSet.has(p.sessionId)).map((p) => [p.sessionId, p])
  );

  const quizIds = cohortQuizzes.map((q) => q.id);
  const myAttempts =
    quizIds.length > 0
      ? await db
          .select()
          .from(assessmentAttempts)
          .where(
            and(
              eq(assessmentAttempts.accountId, account.id),
              inArray(assessmentAttempts.assessmentId, quizIds)
            )
          )
          .orderBy(desc(assessmentAttempts.scorePct))
      : [];

  const totalSessionsCount = Math.max(1, sessions.length);
  const completedSessionIds = new Set<number>();
  for (const s of sessions) {
    const prog = mySessProgress.get(s.id);
    const sQuiz = cohortQuizzes.find((q) => q.sessionId === s.id);
    const passedQuiz = sQuiz
      ? myAttempts.some((a) => a.assessmentId === sQuiz.id && a.isPassed)
      : false;
    if (prog?.isCompleted || passedQuiz) {
      completedSessionIds.add(s.id);
    }
  }

  const completedSessionsCount = completedSessionIds.size;
  const progressPercent = Math.round((completedSessionsCount / totalSessionsCount) * 100);

  // 1. Kiểm tra buổi Livestream sắp diễn ra trong vòng 90 phút tới
  const upcomingLive = sessions.find((s) => {
    if (s.status !== 'SCHEDULED' || !s.scheduledStart) return false;
    const diffMin = (s.scheduledStart.getTime() - now.getTime()) / 60000;
    return diffMin >= -15 && diffMin <= 90;
  });

  if (upcomingLive) {
    return {
      enrollmentId: enrollment.id,
      accountId: account.id,
      studentEmail: account.email,
      studentName,
      cohortId: cohort.id,
      cohortCode: cohort.code,
      courseTitle: course.title,
      scheduleLabel,
      completedSessionsCount,
      totalSessionsCount,
      progressPercent,
      needsReminder: true,
      reason: 'UPCOMING_LIVE_SESSION',
      reasonBadge: 'Sắp vào lớp trực tuyến',
      targetSessionId: upcomingLive.id,
      targetSessionOrder: upcomingLive.sessionOrder,
      targetSessionTitle: upcomingLive.title,
      actionPath: `/live/${upcomingLive.id}`,
      ctaLabel: `Vào phòng Live Buổi ${upcomingLive.sessionOrder}`,
      defaultSubject: `⏰ [3T Academy] Sắp tới giờ học trực tuyến Buổi ${upcomingLive.sessionOrder} lớp ${cohort.code}!`,
      defaultHeadline: `Hẹn gặp ${studentName} tại lớp trực tuyến Buổi ${upcomingLive.sessionOrder}`,
      defaultBody: `Buổi ${upcomingLive.sessionOrder} ("${upcomingLive.title}") của lớp ${cohort.code} sắp bắt đầu. Bạn mở sẵn tài liệu PDF và vào phòng học sớm vài phút để trao đổi trực tiếp cùng giảng viên nhé!`,
    };
  }

  const policy = await getAcademicCompletionPolicy();
  const requiredSessionsCount = computeRequiredSessionsCount(
    totalSessionsCount,
    policy.requiredSessionCompletionPct
  );

  // 2. Đã hoàn thành đủ tỷ lệ số buổi quy định nhưng chưa thi cuối kỳ
  if (
    completedSessionsCount >= requiredSessionsCount &&
    sessions.length > 0 &&
    !enrollment.finalExamPassed &&
    enrollment.status !== 'COMPLETED'
  ) {
    return {
      enrollmentId: enrollment.id,
      accountId: account.id,
      studentEmail: account.id ? account.email : '',
      studentName,
      cohortId: cohort.id,
      cohortCode: cohort.code,
      courseTitle: course.title,
      scheduleLabel,
      completedSessionsCount,
      totalSessionsCount,
      progressPercent,
      needsReminder: true,
      reason: 'FINAL_EXAM_READY',
      reasonBadge: 'Sẵn sàng thi tốt nghiệp',
      actionPath: `/app/exam/${cohort.id}`,
      ctaLabel: 'Vào phòng Thi cuối khóa ngay',
      defaultSubject: `🎓 [${policy.branding.academyName}] ${studentName} ơi, bạn đã đủ điều kiện dự thi tốt nghiệp khóa ${cohort.code}!`,
      defaultHeadline: `Chúc mừng bạn đã hoàn thành ${completedSessionsCount}/${totalSessionsCount} buổi học đủ điều kiện dự thi!`,
      defaultBody: `Bạn đã đáp ứng điều kiện tiến độ của khóa "${course.title}". Chỉ còn bước Kỳ thi sát hạch cuối khóa (đạt từ ${policy.finalExamPassPct}%) để nhận Chứng chỉ tốt nghiệp xác thực số của ${policy.branding.academyName} — dành ${policy.defaultFinalExamDurationMinutes} phút yên tĩnh để hoàn tất chặng cuối nhé!`,
    };
  }

  // 3. Kiểm tra có buổi nào làm trượt bài Quiz mở khóa chưa qua được không
  for (const s of sessions) {
    if (completedSessionIds.has(s.id)) continue;
    const sQuiz = cohortQuizzes.find((q) => q.sessionId === s.id);
    if (!sQuiz) continue;
    const failedForSess = myAttempts.filter(
      (a) => a.assessmentId === sQuiz.id && !a.isPassed
    );
    if (failedForSess.length > 0) {
      const bestPct = Math.round(Number(failedForSess[0]?.scorePct ?? 0));
      const quizPassPct = sQuiz.passScorePct || policy.sessionQuizPassPct;
      return {
        enrollmentId: enrollment.id,
        accountId: account.id,
        studentEmail: account.email,
        studentName,
        cohortId: cohort.id,
        cohortCode: cohort.code,
        courseTitle: course.title,
        scheduleLabel,
        completedSessionsCount,
        totalSessionsCount,
        progressPercent,
        needsReminder: true,
        reason: 'QUIZ_STRUGGLE',
        reasonBadge: 'Hỗ trợ vượt bài kiểm tra',
        targetSessionId: s.id,
        targetSessionOrder: s.sessionOrder,
        targetSessionTitle: s.title,
        failedQuizBestScorePct: bestPct,
        actionPath: `/app/cohorts/${cohort.id}/sessions/${s.id}`,
        ctaLabel: `Ôn lại Buổi ${s.sessionOrder} & Làm lại Quiz`,
        defaultSubject: `💡 [${policy.branding.academyName}] Chỉ còn thiếu một chút để mở khóa Buổi ${s.sessionOrder} lớp ${cohort.code}!`,
        defaultHeadline: `Cùng tháo gỡ vướng mắc ở Buổi ${s.sessionOrder} nhé ${studentName} ơi`,
        defaultBody: `Mình thấy bạn đã thử sức bài kiểm tra Buổi ${s.sessionOrder} ("${s.title}") và đạt ${bestPct}% (mốc đạt là ${quizPassPct}%). Bạn có thể mở lại tài liệu PDF đi kèm hoặc hỏi trực tiếp Trợ giảng AI ngay trong phòng học để nắm chắc ý còn phân vân rồi thử lại nhé!`,
      };
    }
  }

  // 4. Kiểm tra đang xem dở video bài giảng (`lastPositionSec >= 20`)
  for (const s of sessions) {
    if (completedSessionIds.has(s.id)) continue;
    const prog = mySessProgress.get(s.id);
    if (prog && prog.lastPositionSec >= 20) {
      const mmss = formatMmSs(prog.lastPositionSec);
      return {
        enrollmentId: enrollment.id,
        accountId: account.id,
        studentEmail: account.email,
        studentName,
        cohortId: cohort.id,
        cohortCode: cohort.code,
        courseTitle: course.title,
        scheduleLabel,
        completedSessionsCount,
        totalSessionsCount,
        progressPercent,
        needsReminder: true,
        reason: 'PAUSED_VIDEO',
        reasonBadge: `Đang xem dở tại ${mmss}`,
        targetSessionId: s.id,
        targetSessionOrder: s.sessionOrder,
        targetSessionTitle: s.title,
        resumePositionSec: prog.lastPositionSec,
        actionPath: `/app/cohorts/${cohort.id}/sessions/${s.id}?t=${prog.lastPositionSec}`,
        ctaLabel: `Xem tiếp Buổi ${s.sessionOrder} từ ${mmss}`,
        defaultSubject: `🌱 [3T Academy] ${studentName} ơi, xem tiếp Buổi ${s.sessionOrder} từ mốc ${mmss} nhé!`,
        defaultHeadline: `Tiếp nối mạch bài giảng Buổi ${s.sessionOrder} đang xem dở`,
        defaultBody: `Hệ thống đã lưu sẵn vị trí bạn dừng lại ở phút ${mmss} trong Buổi ${s.sessionOrder} ("${s.title}"). Tối nay dành khoảng 15 phút xem nốt phần còn lại và làm bài trắc nghiệm ngắn để mở khóa buổi tiếp theo nha!`,
      };
    }
  }

  // 5. Kiểm tra còn buổi `REPLAY_READY` chưa bắt đầu học
  const nextUnlearnedReplay = sessions.find(
    (s) => s.status === 'REPLAY_READY' && !completedSessionIds.has(s.id)
  );

  if (nextUnlearnedReplay) {
    return {
      enrollmentId: enrollment.id,
      accountId: account.id,
      studentEmail: account.email,
      studentName,
      cohortId: cohort.id,
      cohortCode: cohort.code,
      courseTitle: course.title,
      scheduleLabel,
      completedSessionsCount,
      totalSessionsCount,
      progressPercent,
      needsReminder: true,
      reason: 'BEHIND_COHORT_PACE',
      reasonBadge: 'Giữ nhịp tiến độ lớp học',
      targetSessionId: nextUnlearnedReplay.id,
      targetSessionOrder: nextUnlearnedReplay.sessionOrder,
      targetSessionTitle: nextUnlearnedReplay.title,
      actionPath: `/app/cohorts/${cohort.id}/sessions/${nextUnlearnedReplay.id}`,
      ctaLabel: `Bắt đầu Buổi ${nextUnlearnedReplay.sessionOrder} ngay`,
      defaultSubject: `📚 [3T Academy] Bản ghi & PDF Buổi ${nextUnlearnedReplay.sessionOrder} (${cohort.code}) đã sẵn sàng cho bạn!`,
      defaultHeadline: `Dành 15 phút giữ nhịp học cùng lớp ${cohort.code} nhé`,
      defaultBody: `Buổi ${nextUnlearnedReplay.sessionOrder} ("${nextUnlearnedReplay.title}") đã có đầy đủ video bài giảng, mục lục chương tự động và tài liệu PDF chi tiết. Bạn tranh thủ xem trước buổi học tới để theo kịp tiến độ cả lớp nhé!`,
    };
  }

  // Trường hợp học viên đã hoàn thành hết hoặc lớp chưa có bài nào mở
  return {
    enrollmentId: enrollment.id,
    accountId: account.id,
    studentEmail: account.email,
    studentName,
    cohortId: cohort.id,
    cohortCode: cohort.code,
    courseTitle: course.title,
    scheduleLabel,
    completedSessionsCount,
    totalSessionsCount,
    progressPercent,
    needsReminder: false,
    reason: 'BEHIND_COHORT_PACE',
    reasonBadge: 'Đúng tiến độ',
    actionPath: `/app/cohorts/${cohort.id}`,
    ctaLabel: 'Mở không gian lớp học',
    defaultSubject: `🌱 [3T Academy] Cập nhật tiến độ học tập lớp ${cohort.code}`,
    defaultHeadline: `Bạn đang giữ nhịp học tập rất tốt tại ${cohort.code}!`,
    defaultBody: `Cảm ơn ${studentName} đã duy trì tiến độ học tập đều đặn (${completedSessionsCount}/${totalSessionsCount} buổi) trong khóa "${course.title}". Hãy tiếp tục phát huy tinh thần này ở các buổi tiếp theo nhé!`,
  };
}

/**
 * Dùng AI (Gemini/Groq) viết lại 2-3 câu khích lệ tự nhiên, ấm áp sát đúng dữ kiện thật của học viên.
 */
async function craftPersonalizedAiReminderNote(
  diag: EnrollmentStudyDiagnosis
): Promise<string> {
  try {
    const aiNote = await generateGeminiText({
      systemInstruction:
        'Bạn là Trợ lý Đồng hành Học tập thân thiện của học viện công nghệ 3T Academy. ' +
        'Hãy viết ĐÚNG 2 đến 3 câu ngắn gọn (tối đa 75 từ, tiếng Việt tự nhiên, ấm áp, khích lệ, không dùng markdown tiêu đề, không thêm lời chào đầu hay chữ ký cuối vì khung email đã có sẵn). ' +
        'Bám sát chính xác tình trạng thật của học viên bên dưới để gợi ý bước tiếp theo thật nhẹ nhàng, dễ bắt tay làm ngay.',
      prompt: [
        `Tên học viên: ${diag.studentName}`,
        `Khóa học: ${diag.courseTitle} (Lớp ${diag.cohortCode})`,
        `Tiến độ: ${diag.completedSessionsCount}/${diag.totalSessionsCount} buổi (${diag.progressPercent}%)`,
        `Tình huống hiện tại: ${diag.reason} (${diag.reasonBadge})`,
        diag.targetSessionTitle
          ? `Buổi đang cần chú ý: Buổi ${diag.targetSessionOrder} - ${diag.targetSessionTitle}`
          : '',
        diag.resumePositionSec
          ? `Đang xem dở tại mốc: ${formatMmSs(diag.resumePositionSec)}`
          : '',
        diag.failedQuizBestScorePct !== undefined
          ? `Điểm bài kiểm tra gần nhất: ${diag.failedQuizBestScorePct}% (cần đạt 70%)`
          : '',
      ]
        .filter(Boolean)
        .join('\n'),
      temperature: 0.35,
      timeoutMs: 5500,
    });

    if (aiNote && aiNote.trim().length >= 25) {
      return aiNote.trim().replace(/^["']|["']$/g, '');
    }
  } catch {
    // Tự động dùng lời nhắn chuẩn theo tình huống nếu AI tạm quá tải
  }
  return diag.defaultBody;
}

export interface DispatchReminderResult {
  sent: boolean;
  skippedReason?: string;
  notificationId?: string;
  enrollmentId: string;
  userId: string;
  studentEmail: string;
  type: 'AI_STUDY_REMINDER';
  reason: StudyReminderReason;
  reasonBadge: string;
  title: string;
  message: string;
  actionUrl: string;
  createdAt: string;
  emailDelivery: EmailSendResult | null;
}

/**
 * Thực thi nhắc học cho 1 học viên: kiểm tra Cooldown (nếu chạy tự động), sinh nội dung AI,
 * lưu Chuông thông báo Web (`notifications`) và gửi Email HTML qua Gmail SMTP.
 */
export async function dispatchAiStudyReminderForEnrollment(
  enrollmentId: number,
  options?: {
    forceManual?: boolean;
    sendEmail?: boolean;
    skipRateLimitDelay?: boolean;
  }
): Promise<DispatchReminderResult | null> {
  const [enr] = await db
    .select()
    .from(enrollments)
    .where(eq(enrollments.id, enrollmentId))
    .limit(1);
  if (!enr) return null;

  const now = new Date();
  const policy = await getAcademicCompletionPolicy();
  if (!options?.forceManual) {
    if (!policy.reminderEnabled) {
      return {
        sent: false,
        skippedReason: 'REMINDER_DISABLED_BY_ADMIN',
        enrollmentId: String(enrollmentId),
        userId: String(enr.accountId),
        studentEmail: '',
        type: 'AI_STUDY_REMINDER',
        reason: 'BEHIND_COHORT_PACE',
        reasonBadge: 'Tạm tắt nhắc tự động',
        title: '',
        message: '',
        actionUrl: '',
        createdAt: now.toISOString(),
        emailDelivery: null,
      };
    }

    if (isWithinVietnamQuietHours(now, policy.quietHoursStart, policy.quietHoursEnd)) {
      return {
        sent: false,
        skippedReason: 'QUIET_HOURS_VN',
        enrollmentId: String(enrollmentId),
        userId: String(enr.accountId),
        studentEmail: '',
        type: 'AI_STUDY_REMINDER',
        reason: 'BEHIND_COHORT_PACE',
        reasonBadge: 'Khung giờ nghỉ ngơi',
        title: '',
        message: '',
        actionUrl: '',
        createdAt: now.toISOString(),
        emailDelivery: null,
      };
    }

    if (isInReminderCooldown(enr.lastRemindedAt, policy.reminderCooldownHours, now)) {
      return {
        sent: false,
        skippedReason: 'COOLDOWN_ACTIVE',
        enrollmentId: String(enrollmentId),
        userId: String(enr.accountId),
        studentEmail: '',
        type: 'AI_STUDY_REMINDER',
        reason: 'BEHIND_COHORT_PACE',
        reasonBadge: 'Đã nhắc gần đây',
        title: '',
        message: '',
        actionUrl: '',
        createdAt: now.toISOString(),
        emailDelivery: null,
      };
    }
  }

  const diag = await diagnoseEnrollmentStudyState(enrollmentId, now);
  if (!diag) return null;

  if (!options?.forceManual && !diag.needsReminder) {
    return {
      sent: false,
      skippedReason: 'ALREADY_ON_TRACK',
      enrollmentId: String(enrollmentId),
      userId: String(diag.accountId),
      studentEmail: diag.studentEmail,
      type: 'AI_STUDY_REMINDER',
      reason: diag.reason,
      reasonBadge: diag.reasonBadge,
      title: diag.defaultHeadline,
      message: diag.defaultBody,
      actionUrl: diag.actionPath,
      createdAt: now.toISOString(),
      emailDelivery: null,
    };
  }

  const personalizedBody = await craftPersonalizedAiReminderNote(diag);
  const fullWebUrl = `${env.PUBLIC_WEB_URL}${diag.actionPath}`;

  let createdNotifId = '';
  await db.transaction(async (tx) => {
    await tx
      .update(enrollments)
      .set({ lastRemindedAt: now })
      .where(eq(enrollments.id, enrollmentId));

    const [notif] = await tx
      .insert(notifications)
      .values({
        recipientId: diag.accountId,
        type: 'AI_STUDY_REMINDER',
        title: diag.defaultHeadline,
        body: personalizedBody,
        metadata: {
          enrollmentId: diag.enrollmentId,
          cohortId: diag.cohortId,
          cohortCode: diag.cohortCode,
          sessionId: diag.targetSessionId ?? null,
          reason: diag.reason,
          reasonBadge: diag.reasonBadge,
          actionUrl: diag.actionPath,
        },
      })
      .returning();
    createdNotifId = String(notif?.id ?? Date.now());
  });

  let emailDelivery: EmailSendResult | null = null;
  if (options?.sendEmail !== false && diag.studentEmail) {
    emailDelivery = await sendStudyReminderEmail(
      {
        toEmail: diag.studentEmail,
        studentName: diag.studentName,
        cohortCode: diag.cohortCode,
        courseTitle: diag.courseTitle,
        scheduleLabel: diag.scheduleLabel,
        subject: diag.defaultSubject,
        headline: diag.defaultHeadline,
        aiCoachingNote: personalizedBody,
        progressPercent: diag.progressPercent,
        completedSessionsCount: diag.completedSessionsCount,
        totalSessionsCount: diag.totalSessionsCount,
        ctaLabel: diag.ctaLabel,
        ctaUrl: fullWebUrl,
        reasonBadge: diag.reasonBadge,
      },
      { skipRateLimitDelay: options?.skipRateLimitDelay }
    );
  }

  return {
    sent: true,
    notificationId: createdNotifId,
    enrollmentId: String(enrollmentId),
    userId: String(diag.accountId),
    studentEmail: diag.studentEmail,
    type: 'AI_STUDY_REMINDER',
    reason: diag.reason,
    reasonBadge: diag.reasonBadge,
    title: diag.defaultHeadline,
    message: personalizedBody,
    actionUrl: diag.actionPath,
    createdAt: now.toISOString(),
    emailDelivery,
  };
}

/**
 * Quét toàn bộ học viên đang học (`ACTIVE`) thuộc một lớp hoặc toàn hệ thống để gửi nhắc học thông minh.
 */
export async function runAutomatedStudyReminderSweep(options?: {
  cohortId?: number;
  forceIgnoreCooldown?: boolean;
  limit?: number;
}) {
  const activeEnrs = await db
    .select({
      id: enrollments.id,
      accountId: enrollments.accountId,
      cohortId: enrollments.cohortId,
      email: accounts.email,
    })
    .from(enrollments)
    .innerJoin(cohorts, eq(enrollments.cohortId, cohorts.id))
    .innerJoin(accounts, eq(enrollments.accountId, accounts.id))
    .where(
      and(
        eq(enrollments.status, 'ACTIVE'),
        options?.cohortId
          ? eq(enrollments.cohortId, options.cohortId)
          : inArray(cohorts.status, ['ONGOING', 'OPENING', 'COMPLETED'])
      )
    )
    .limit(options?.limit ?? 50);

  const dispatched: DispatchReminderResult[] = [];
  const skipped: Array<{ enrollmentId: string; reason: string }> = [];

  for (const row of activeEnrs) {
    await recomputeAndPersistCohortEnrollmentRisk({
      accountId: row.accountId,
      cohortId: row.cohortId,
    }).catch(() => null);
    const isSeedDemoEmail = row.email.toLowerCase().endsWith('@3t.edu.vn');
    const res = await dispatchAiStudyReminderForEnrollment(row.id, {
      forceManual: Boolean(options?.forceIgnoreCooldown),
      // Khi bộ lập lịch ngầm 15 phút tự quét tài khoản mẫu `@3t.edu.vn`, chỉ bắn Chuông Web để tránh dội hộp thư cá nhân;
      // còn với email học viên thật hoặc khi Giảng viên bấm nút Quét trên UI (`cohortId` / `forceIgnoreCooldown`) thì gửi đủ cả Gmail!
      sendEmail: !isSeedDemoEmail || Boolean(options?.cohortId || options?.forceIgnoreCooldown),
    });
    if (!res) continue;
    if (res.sent) {
      dispatched.push(res);
    } else {
      skipped.push({
        enrollmentId: res.enrollmentId,
        reason: res.skippedReason || 'SKIPPED',
      });
    }
  }

  return {
    scannedCount: activeEnrs.length,
    sentCount: dispatched.length,
    skippedCount: skipped.length,
    smtpConfigured: isGmailSmtpConfigured(),
    dispatched,
    skipped,
  };
}

let schedulerIntervalRef: ReturnType<typeof setInterval> | null = null;

/**
 * Khởi động bộ lập lịch tự động kiểm tra lịch học & sức khỏe tiến độ học viên định kỳ mỗi 15 phút.
 */
export function startStudyReminderScheduler(): void {
  if (!env.REMINDER_SCHEDULER_ENABLED || env.NODE_ENV === 'test') {
    return;
  }
  if (schedulerIntervalRef) {
    return;
  }

  logger.info(
    {
      smtpConfigured: isGmailSmtpConfigured(),
      cooldownHours: env.REMINDER_COOLDOWN_HOURS,
    },
    'AI Study Reminder background scheduler started (15-minute check interval)'
  );

  schedulerIntervalRef = setInterval(() => {
    void runAutomatedStudyReminderSweep({ limit: 25 }).catch((err) => {
      logger.warn({ err: String(err) }, 'Scheduled study reminder sweep skipped');
    });
  }, 15 * 60 * 1000);

  schedulerIntervalRef.unref?.();
}

export function stopStudyReminderScheduler(): void {
  if (schedulerIntervalRef) {
    clearInterval(schedulerIntervalRef);
    schedulerIntervalRef = null;
  }
}
