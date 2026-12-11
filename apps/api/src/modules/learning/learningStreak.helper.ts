import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../../db/index.js';
import {
  chatMessages,
  chatSessions,
  learnerInteractions,
  type LearnerInteractionType,
} from '../../db/schema/index.js';

const VN_UTC_OFFSET_MS = 7 * 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;
const VN_DAY_LABELS = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'] as const;

export interface StreakCalendarDayItem {
  date: string;
  dayLabel: string;
  shortDate: string;
  active: boolean;
  isToday: boolean;
}

export interface LearningHabitStreakSummary {
  streakDays: number;
  studiedToday: boolean;
  streakAtRiskToday: boolean;
  longestStreakDays: number;
  totalActiveDays: number;
  last7Days: StreakCalendarDayItem[];
}

/**
 * Chuyển một mốc thời gian bất kỳ sang ngày lịch theo múi giờ Việt Nam (`Asia/Ho_Chi_Minh`, `UTC+7`) dạng `YYYY-MM-DD`.
 */
export function toVietnamDateKey(input: Date | string | number | null | undefined): string | null {
  if (input == null) return null;
  const dateObj = input instanceof Date ? input : new Date(input);
  const ms = dateObj.getTime();
  if (!Number.isFinite(ms)) return null;
  return new Date(ms + VN_UTC_OFFSET_MS).toISOString().slice(0, 10);
}

function dateKeyToUtcMidnightMs(dateKey: string): number {
  const [y = 1970, m = 1, d = 1] = dateKey.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function shiftDateKey(dateKey: string, deltaDays: number): string {
  const shiftedMs = dateKeyToUtcMidnightMs(dateKey) + deltaDays * DAY_MS;
  return new Date(shiftedMs).toISOString().slice(0, 10);
}

function formatCalendarDayMeta(dateKey: string): { dayLabel: string; shortDate: string } {
  const utcDate = new Date(dateKeyToUtcMidnightMs(dateKey));
  const dow = utcDate.getUTCDay();
  const [, mm = '01', dd = '01'] = dateKey.split('-');
  return {
    dayLabel: VN_DAY_LABELS[dow] ?? 'CN',
    shortDate: `${dd}/${mm}`,
  };
}

/**
 * Tính toán chuẩn xác Chuỗi ngày học đều đặn (`LearningHabitStreakSummary`) từ tập hợp các mốc thời gian hoạt động học tập thật:
 * - Gộp theo ngày dương lịch Việt Nam (`UTC+7`): học nhiều lần trong cùng 1 ngày vẫn tính là 1 ngày duy nhất.
 * - Nếu hôm nay đã học: tính chuỗi ngày liên tiếp lùi từ hôm nay (`studiedToday = true`).
 * - Nếu hôm nay chưa học nhưng hôm qua có học: chuỗi ngày từ hôm qua vẫn còn hiệu lực trong ngày hôm nay (`streakAtRiskToday = true`)
 *   để học viên kịp vào học nối dài chuỗi; nếu nghỉ cả hôm qua lẫn hôm nay thì `streakDays = 0`.
 */
export function computeLearningStreakFromTimestamps(
  timestamps: Array<Date | string | number | null | undefined>,
  now: Date = new Date()
): LearningHabitStreakSummary {
  const todayKey = toVietnamDateKey(now) ?? new Date(Date.now() + VN_UTC_OFFSET_MS).toISOString().slice(0, 10);
  const yesterdayKey = shiftDateKey(todayKey, -1);

  const activeDateSet = new Set<string>();
  for (const ts of timestamps) {
    const key = toVietnamDateKey(ts);
    if (key && key <= todayKey) {
      activeDateSet.add(key);
    }
  }

  const studiedToday = activeDateSet.has(todayKey);
  const studiedYesterday = activeDateSet.has(yesterdayKey);

  let streakDays = 0;
  if (studiedToday || studiedYesterday) {
    let cursor = studiedToday ? todayKey : yesterdayKey;
    while (activeDateSet.has(cursor)) {
      streakDays += 1;
      cursor = shiftDateKey(cursor, -1);
    }
  }

  // Tính kỷ lục chuỗi dài nhất lịch sử (`longestStreakDays`)
  const sortedDates = Array.from(activeDateSet).sort();
  let longestStreakDays = 0;
  let currentRun = 0;
  let prevMs: number | null = null;

  for (const dKey of sortedDates) {
    const curMs = dateKeyToUtcMidnightMs(dKey);
    if (prevMs !== null && curMs - prevMs === DAY_MS) {
      currentRun += 1;
    } else {
      currentRun = 1;
    }
    if (currentRun > longestStreakDays) {
      longestStreakDays = currentRun;
    }
    prevMs = curMs;
  }

  const last7Days: StreakCalendarDayItem[] = [];
  for (let offset = -6; offset <= 0; offset += 1) {
    const dKey = shiftDateKey(todayKey, offset);
    const meta = formatCalendarDayMeta(dKey);
    last7Days.push({
      date: dKey,
      dayLabel: meta.dayLabel,
      shortDate: meta.shortDate,
      active: activeDateSet.has(dKey),
      isToday: dKey === todayKey,
    });
  }

  return {
    streakDays,
    studiedToday,
    streakAtRiskToday: !studiedToday && studiedYesterday,
    longestStreakDays: Math.max(longestStreakDays, streakDays),
    totalActiveDays: activeDateSet.size,
    last7Days,
  };
}

const ACTIVE_STUDY_INTERACTION_TYPES: LearnerInteractionType[] = [
  'VIDEO_WATCH_PROGRESS',
  'QUIZ_ATTEMPT_SUBMIT',
  'TUTOR_QUESTION',
  'REMINDER_ACTED',
];

/**
 * Truy vấn bổ sung lịch sử tương tác học tập & hỏi đáp AI Tutor của học viên, kết hợp cùng
 * `session_progress` và `assessment_attempts` đã tải sẵn ở `/me/dashboard` để tính chuỗi ngày học thật.
 */
export async function queryAndComputeAccountLearningStreak(params: {
  accountId: number;
  progressRows: Array<{
    lastPositionSec?: number | null;
    maxWatchedSec?: number | null;
    attendedLive?: boolean | null;
    isCompleted?: boolean | null;
    lastActivityAt?: Date | null;
    completedAt?: Date | null;
  }>;
  attemptRows: Array<{
    startedAt?: Date | null;
    submittedAt?: Date | null;
  }>;
  now?: Date;
}): Promise<LearningHabitStreakSummary> {
  const { accountId, progressRows, attemptRows, now } = params;

  const [interactionRows, tutorMsgRows] = await Promise.all([
    db
      .select({ createdAt: learnerInteractions.createdAt })
      .from(learnerInteractions)
      .where(
        and(
          eq(learnerInteractions.accountId, accountId),
          inArray(learnerInteractions.interactionType, ACTIVE_STUDY_INTERACTION_TYPES)
        )
      )
      .orderBy(desc(learnerInteractions.createdAt))
      .limit(400),
    db
      .select({ createdAt: chatMessages.createdAt })
      .from(chatMessages)
      .innerJoin(chatSessions, eq(chatMessages.chatSessionId, chatSessions.id))
      .where(and(eq(chatSessions.accountId, accountId), eq(chatMessages.role, 'user')))
      .orderBy(desc(chatMessages.createdAt))
      .limit(250),
  ]);

  const activityTimestamps: Array<Date | null | undefined> = [];

  for (const p of progressRows) {
    const hasMeaningfulProgress =
      (p.lastPositionSec ?? 0) > 0 ||
      (p.maxWatchedSec ?? 0) > 0 ||
      Boolean(p.attendedLive) ||
      Boolean(p.isCompleted);
    if (hasMeaningfulProgress && p.lastActivityAt) {
      activityTimestamps.push(p.lastActivityAt);
    }
    if (p.completedAt) {
      activityTimestamps.push(p.completedAt);
    }
  }

  for (const att of attemptRows) {
    if (att.submittedAt) activityTimestamps.push(att.submittedAt);
    else if (att.startedAt) activityTimestamps.push(att.startedAt);
  }

  for (const row of interactionRows) {
    activityTimestamps.push(row.createdAt);
  }

  for (const msg of tutorMsgRows) {
    activityTimestamps.push(msg.createdAt);
  }

  return computeLearningStreakFromTimestamps(activityTimestamps, now);
}
