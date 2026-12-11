import { eq, ilike, and } from 'drizzle-orm';
import { env } from '../config/env.js';
import { db } from './index.js';
import {
  cohorts,
  classSessions,
  assessments,
  accounts,
  userProfiles,
  instructorProfiles,
} from './schema/index.js';

/**
 * Normalizes a mastery score from PostgreSQL (canonical scale: 0..100).
 * Strictly fractional legacy values (0 < num < 1.0) are scaled to 0..100,
 * while 1..100 values are preserved directly so 1% never becomes 100%.
 */
export function normalizeMasteryScore(raw: number | null | undefined): number {
  if (raw === null || raw === undefined || Number.isNaN(Number(raw))) return 0;
  const num = Number(raw);
  if (num > 0 && num < 1.0) {
    return Math.min(100, Math.max(0, Math.round(num * 100)));
  }
  return Math.min(100, Math.max(0, Math.round(num)));
}

/**
 * Converts a 0..100 score for canonical storage in PostgreSQL
 * (`student_skill_states.mastery_score` CHECK BETWEEN 0.0 AND 100.0).
 */
export function toDbMasteryScore(score0to100: number): number {
  const clamped = Math.min(100, Math.max(0, Number(score0to100) || 0));
  return Number(clamped.toFixed(2));
}

/**
 * Escapes PostgreSQL LIKE/ILIKE wildcard characters (`%`, `_`, `\`) in user-supplied
 * input so it is matched literally instead of being interpreted as a pattern.
 */
function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/**
 * Resolves a Cohort record by numeric ID or cohort code.
 */
export async function resolveCohort(idOrCode: string | string[] | number | undefined | null) {
  const firstVal = Array.isArray(idOrCode) ? idOrCode[0] : idOrCode;
  if (firstVal === undefined || firstVal === null || firstVal === '') return undefined;
  const raw = String(firstVal).trim();
  const numId = Number(raw);
  const escapedRaw = escapeLikePattern(raw);

  if (Number.isInteger(numId) && numId > 0) {
    const [byId] = await db.select().from(cohorts).where(eq(cohorts.id, numId)).limit(1);
    if (byId) return byId;
  }

  const [byCode] = await db
    .select()
    .from(cohorts)
    .where(ilike(cohorts.code, escapedRaw))
    .limit(1);
  if (byCode) return byCode;

  if (raw.length >= 3) {
    const [byPartial] = await db
      .select()
      .from(cohorts)
      .where(ilike(cohorts.code, `%${escapedRaw}%`))
      .limit(1);
    return byPartial;
  }
  return undefined;
}

/**
 * Resolves a ClassSession record by numeric ID or session identifier.
 */
export async function resolveSession(
  idOrCode: string | string[] | number | undefined | null,
  cohortIdHint?: number
) {
  const firstVal = Array.isArray(idOrCode) ? idOrCode[0] : idOrCode;
  if (firstVal === undefined || firstVal === null || firstVal === '') return undefined;
  const raw = String(firstVal).trim();
  const numId = Number(raw);

  if (Number.isInteger(numId) && numId > 0) {
    const [byId] = await db.select().from(classSessions).where(eq(classSessions.id, numId)).limit(1);
    if (byId) return byId;
  }

  const kMatch = raw.match(/sess(?:ion)?-(?:([a-z0-9-]+)-)?0*(\d+)$/i);
  if (kMatch) {
    const cohortAlias = kMatch[1];
    const orderNum = Number(kMatch[2]);

    if (cohortIdHint && orderNum > 0) {
      const [byHintAndOrder] = await db
        .select()
        .from(classSessions)
        .where(and(eq(classSessions.cohortId, cohortIdHint), eq(classSessions.sessionOrder, orderNum)))
        .limit(1);
      if (byHintAndOrder) return byHintAndOrder;
    }

    if (cohortAlias) {
      const cohort = await resolveCohort(cohortAlias);
      if (cohort && orderNum > 0) {
        const [byCohortAndOrder] = await db
          .select()
          .from(classSessions)
          .where(and(eq(classSessions.cohortId, cohort.id), eq(classSessions.sessionOrder, orderNum)))
          .limit(1);
        if (byCohortAndOrder) return byCohortAndOrder;
      }
    }

    if (orderNum > 0) {
      const [byIdFallback] = await db
        .select()
        .from(classSessions)
        .where(eq(classSessions.id, orderNum))
        .limit(1);
      if (byIdFallback) return byIdFallback;
    }
  }

  return undefined;
}

/**
 * Resolves an Assessment record by numeric ID or assessment identifier.
 */
export async function resolveAssessment(idOrCode: string | string[] | number | undefined | null) {
  const firstVal = Array.isArray(idOrCode) ? idOrCode[0] : idOrCode;
  if (firstVal === undefined || firstVal === null || firstVal === '') return undefined;
  const raw = String(firstVal).trim().replace(/\/proctored$/i, '');
  const numId = Number(raw);

  if (Number.isInteger(numId) && numId > 0) {
    const [byId] = await db.select().from(assessments).where(eq(assessments.id, numId)).limit(1);
    if (byId) return byId;
  }

  const lower = raw.toLowerCase();

  if (lower.includes('final') || lower.startsWith('exam-')) {
    const cleaned = lower
      .replace(/^final-exam-/, '')
      .replace(/^exam-final-/, '')
      .replace(/^exam-/, '');
    const cohort = await resolveCohort(cleaned);
    if (cohort) {
      const [finalExam] = await db
        .select()
        .from(assessments)
        .where(and(eq(assessments.cohortId, cohort.id), eq(assessments.purpose, 'FINAL_EXAM')))
        .limit(1);
      return finalExam;
    }
  }

  if (lower.startsWith('quiz-')) {
    const sessPart = lower.replace(/^quiz-/, '');
    const session = await resolveSession(sessPart.startsWith('sess') ? sessPart : `sess-${sessPart}`);
    if (session) {
      const [sessQuiz] = await db
        .select()
        .from(assessments)
        .where(eq(assessments.sessionId, session.id))
        .limit(1);
      if (sessQuiz) return sessQuiz;
    }
  }

  const trailingDigits = raw.match(/^(\d+)$/);
  if (trailingDigits) {
    const fallbackId = Number(trailingDigits[1]);
    const [byId] = await db.select().from(assessments).where(eq(assessments.id, fallbackId)).limit(1);
    if (byId) return byId;
  }

  return undefined;
}

export function formatScheduleLabels(slots: Array<{ dayOfWeek: number; startTime: string; endTime: string }>) {
  if (!Array.isArray(slots) || slots.length === 0) {
    return {
      scheduleLabel: '',
      timeRangeLabel: '',
    };
  }
  const dayNames = ['Chủ Nhật', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7'];
  const days = slots.map((s) => dayNames[s.dayOfWeek] || `Thứ ${s.dayOfWeek + 1}`);
  const firstSlot = slots[0]!;
  return {
    scheduleLabel: days.join(' & '),
    timeRangeLabel: `${firstSlot.startTime} - ${firstSlot.endTime}`,
  };
}

export async function buildInstructorStaffMap() {
  const [allProfiles, allInstructorMeta, allAccounts] = await Promise.all([
    db.select().from(userProfiles),
    db.select().from(instructorProfiles),
    db.select().from(accounts),
  ]);

  const profileMap = new Map(allProfiles.map((p) => [p.accountId, p]));
  const instructorMap = new Map(allInstructorMeta.map((ip) => [ip.accountId, ip]));
  const accountMap = new Map(allAccounts.map((a) => [a.id, a]));

  return function getStaffForInstructor(instructorId: number) {
    const prof = profileMap.get(instructorId);
    const inst = instructorMap.get(instructorId);
    const acc = accountMap.get(instructorId);
    const fullName = prof?.fullName || acc?.email || '';
    const headline = inst?.headline || prof?.bio || '';
    const avatarUrl = prof?.avatarUrl || '';
    const organization = inst?.organization || '3T AI Academy';

    return {
      instructorName: fullName,
      instructorHeadline: headline,
      instructorAvatarUrl: avatarUrl,
      instructorOrganization: organization,
      staff: [
        {
          id: String(instructorId),
          role: 'INSTRUCTOR' as const,
          fullName,
          headline,
          title: headline,
          bio: inst?.expertiseSummaryMd || prof?.bio || '',
          avatarUrl,
          organization,
        },
      ],
    };
  };
}

// High-availability, fast-loading MP4 video streams with CORS & byte-range support
const RELIABLE_MP4_LECTURE_VIDEOS = [
  'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4',
  'https://www.w3schools.com/html/mov_bbb.mp4',
  'https://media.w3.org/2010/05/sintel/trailer.mp4',
  'https://media.w3.org/2010/05/bunny/trailer.mp4',
  'https://media.w3.org/2010/05/video/movie_300.mp4',
];

// Matches seed placeholder keys that were never uploaded as real objects to R2
const SEED_PLACEHOLDER_KEY_REGEX =
  /^(recordings\/(ai|py|swe|fs|de|do|sec|cloud|data|ml)-|.*\/master\.m3u8$)/i;

/**
 * Phân giải cột `videoR2Key` trong DB thành nguồn phát video hợp lệ (`MP4` / `HLS` / `NONE`) cho trình phát Frontend.
 * - Ưu tiên: (1) URL tuyệt đối `http(s)://` hoặc `/videos/...` -> (2) Domain `R2_PUBLIC_DOMAIN` thật -> (3) MP4 fallback công cộng.
 */
export function resolvePlayableVideoSource(
  videoR2Key: string | null | undefined,
  sessionOrder = 1,
  customR2PublicDomain?: string
): {
  videoUrl: string;
  playbackType: 'MP4' | 'HLS' | 'NONE';
  storageKey: string;
} {
  const raw = (videoR2Key || '').trim();
  if (!raw) {
    return {
      videoUrl: '',
      playbackType: 'NONE',
      storageKey: '',
    };
  }

  const fallbackMp4 =
    RELIABLE_MP4_LECTURE_VIDEOS[
      Math.max(0, sessionOrder - 1) % RELIABLE_MP4_LECTURE_VIDEOS.length
    ] ?? RELIABLE_MP4_LECTURE_VIDEOS[0]!;

  // Full URL (e.g., https://pub-....r2.dev/recordings/session-6/...) or local static lecture video (/videos/lectures/...)
  if (/^https?:\/\//i.test(raw) || raw.startsWith('/videos/')) {
    const isHls = /\.m3u8(\?.*)?$/i.test(raw);
    return {
      videoUrl: raw,
      playbackType: isHls ? 'HLS' : 'MP4',
      storageKey: raw,
    };
  }

  const cleanKey = raw.replace(/^\/+/, '');
  const r2Domain = (
    customR2PublicDomain !== undefined ? customR2PublicDomain : env.R2_PUBLIC_DOMAIN || ''
  ).replace(/\/+$/, '');
  const isR2DomainConfigured =
    Boolean(r2Domain) &&
    !r2Domain.includes('media.yourdomain.com') &&
    !r2Domain.includes('cdn.3t.edu.vn');

  if (
    isR2DomainConfigured &&
    (customR2PublicDomain !== undefined || !SEED_PLACEHOLDER_KEY_REGEX.test(cleanKey))
  ) {
    const fullR2Url = `${r2Domain}/${cleanKey}`;
    const isHls = /\.m3u8(\?.*)?$/i.test(cleanKey);
    return {
      videoUrl: fullR2Url,
      playbackType: isHls ? 'HLS' : 'MP4',
      storageKey: cleanKey,
    };
  }

  return {
    videoUrl: fallbackMp4,
    playbackType: 'MP4',
    storageKey: cleanKey,
  };
}
