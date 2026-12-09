/**
 * ============================================================================
 * TỆP: apps/api/src/integrations/courseRecommendation.service.ts
 * VAI TRÒ:
 *   - Thu thập Lịch sử Tương tác Người học (`learner_interactions`), tự động đồng bộ
 *     Vector Mục tiêu Nghề nghiệp (`user_profiles.goal_embedding` 1024-dim) và
 *     điều phối Hệ thống Khuyến nghị Khóa học Cá nhân hóa Đa Tín hiệu (`V2 Hybrid`).
 *   - Gọi sang Python AI Service (`POST /api/v1/ai/recommendations/courses` — Neural ONNX
 *     `paraphrase-multilingual-MiniLM-L12-v2` + Skill-Gap + Prerequisite + Behavioral Decay),
 *     kèm bộ xếp hạng dự phòng đồng nhất ngay trên Node.js để đảm bảo 100% uptime.
 * ============================================================================
 */
import { and, desc, eq, gte, inArray } from 'drizzle-orm';
import { db } from '../db/index.js';
import {
  categories,
  cohorts,
  courseReviews,
  courses,
  courseSkills,
  enrollments,
  learnerInteractions,
  skills,
  studentSkillStates,
  userProfiles,
  type LearnerInteractionType,
} from '../db/schema/index.js';
import { formatScheduleLabels, normalizeMasteryScore } from '../db/helpers.js';
import { computeSemanticEmbedding1024 } from '../db/seedHelpers.js';
import { cosineSimilarity1024 } from './ragAi.service.js';
import { aiServiceClient } from './aiService.client.js';

export interface PersonalizedCourseRecommendationDto {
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

export interface LearnerRecommendationContextDto {
  hasCareerGoal: boolean;
  careerGoal: string;
  bio: string;
  completedCoursesCount: number;
  enrolledCoursesCount: number;
  trackedInteractionsCount: number;
  cvSkillsCount: number;
  engineSource: 'AI_SERVICE_NEURAL_V2' | 'LOCAL_HYBRID_V2';
}

const BEGINNER_MARKERS_VI = [
  'trái ngành',
  'chưa biết lập trình',
  'chưa biết code',
  'mới bắt đầu',
  'từ con số 0',
  'mất gốc',
  'nhập môn',
  'chưa có nền tảng',
  'chưa từng lập trình',
  'người mới',
];

const SKILL_DOMAIN_ALIASES: Record<string, string[]> = {
  python: ['python', 'python 3', 'asyncio', 'pytest', 'oop python', 'generator'],
  sql: ['sql', 'postgresql', 'postgres', 'window function', 'cte', 'database'],
  web_basics: ['javascript', 'typescript', 'nodejs', 'node.js', 'express', 'fastapi', 'rest api', 'restful api', 'docker', 'git'],
  rag: ['rag', 'hybrid rag', 'pgvector', 'vector search', 'embedding', 'semantic search', 'rerank', 'rrf', 'bm25'],
  llm_agents: ['llm', 'agent', 'langgraph', 'react agent', 'function calling', 'prompt engineering', 'llmops', 'chatbot ai', 'ai engineer', 'kỹ sư ai'],
  backend_arch: ['backend-architecture', 'clean architecture', 'clean layered', 'distributed', 'hệ thống phân tán', 'microservices', 'acid', 'select for update', 'idempotent', 'redis', 'bullmq', 'idor', 'presigned url', 'explain analyze', 'chịu tải', 'kiến trúc backend', 'senior backend', 'backend engineer', 'backend chuyên sâu', 'race condition', 'zod'],
  data_eng: ['kafka', 'spark', 'pyspark', 'lakehouse', 'parquet', 'dbt', 'medallion', 'streaming', 'data engineer', 'kỹ sư dữ liệu', 'data pipeline', 'etl', 'star schema', 'feature store'],
};

function normalizeVi(raw: string): string {
  return (raw || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function stripNegatedClauses(raw: string): string {
  return normalizeVi(raw)
    .replace(
      /(?:chưa\s+biết|không\s+biết|chưa\s+học|chưa\s+vững|chưa\s+có\s+kinh\s+nghiệm|yếu|mất\s+gốc)[^.,;\n]{0,45}/g,
      ' '
    )
    .replace(/\s+/g, ' ')
    .trim();
}

function mapTextToDomains(raw: string): Set<string> {
  const norm = normalizeVi(raw);
  const out = new Set<string>();
  for (const [domain, aliases] of Object.entries(SKILL_DOMAIN_ALIASES)) {
    if (aliases.some((al) => norm.includes(al))) {
      out.add(domain);
    }
  }
  return out;
}

/**
 * Tự động cập nhật `user_profiles.goal_embedding` (1024 chiều) mỗi khi học viên sửa Mục tiêu, Tiểu sử hoặc tải CV mới.
 */
export async function syncUserProfileGoalEmbedding(accountId: number): Promise<void> {
  try {
    const [prof] = await db
      .select()
      .from(userProfiles)
      .where(eq(userProfiles.accountId, accountId))
      .limit(1);
    if (!prof) return;

    const cv = (prof.cvParsedData || {}) as {
      headline?: string;
      careerObjective?: string;
      skills?: string[];
      externalSkills?: string[];
    };
    const allCvSkills = [
      ...(Array.isArray(cv.skills) ? cv.skills : []),
      ...(Array.isArray(cv.externalSkills) ? cv.externalSkills : []),
    ].join(', ');

    const combinedGoalText = [
      prof.careerGoal || '',
      cv.careerObjective || '',
      cv.headline || '',
      prof.bio || '',
      allCvSkills ? `Kỹ năng hiện có: ${allCvSkills}` : '',
    ]
      .map((s) => s.trim())
      .filter(Boolean)
      .join('. ');

    if (!combinedGoalText) return;
    const goalVec = computeSemanticEmbedding1024(combinedGoalText);
    await db
      .update(userProfiles)
      .set({ goalEmbedding: goalVec })
      .where(eq(userProfiles.accountId, accountId));
  } catch {
    // Bỏ qua an toàn nếu môi trường unit test không bật cột vector
  }
}

/**
 * Ghi nhận sự kiện tương tác học tập/khám phá khóa học vào bảng `learner_interactions` (có chống trùng trong 45 giây).
 */
export async function recordLearnerInteraction(params: {
  accountId?: number | null;
  interactionType: LearnerInteractionType;
  courseIdOrSlug?: string | number | null;
  cohortId?: number | null;
  sessionId?: number | null;
  queryText?: string | null;
  weight?: number;
  metadata?: Record<string, unknown>;
}): Promise<{ recorded: boolean }> {
  try {
    let resolvedCourseId: number | null = null;
    if (params.courseIdOrSlug !== undefined && params.courseIdOrSlug !== null) {
      const raw = String(params.courseIdOrSlug).trim();
      const asNum = Number(raw);
      if (Number.isInteger(asNum) && asNum > 0) {
        resolvedCourseId = asNum;
      } else if (raw.length > 0) {
        const [matchedCourse] = await db
          .select({ id: courses.id })
          .from(courses)
          .where(eq(courses.slug, raw))
          .limit(1);
        resolvedCourseId = matchedCourse?.id ?? null;
      }
    }

    if (!resolvedCourseId && params.cohortId && Number.isInteger(params.cohortId) && params.cohortId > 0) {
      const [chRow] = await db.select({ courseId: cohorts.courseId }).from(cohorts).where(eq(cohorts.id, params.cohortId)).limit(1);
      resolvedCourseId = chRow?.courseId ?? null;
    }
    const cleanedQuery = params.queryText ? params.queryText.trim().slice(0, 300) : null;
    if (
      !resolvedCourseId &&
      !params.cohortId &&
      !params.sessionId &&
      !cleanedQuery &&
      params.interactionType !== 'CAREER_GOAL_UPDATE' &&
      params.interactionType !== 'REMINDER_ACTED'
    ) {
      return { recorded: false };
    }

    // Chống ghi lặp liên tiếp cùng hành vi trong vòng 45 giây khi user F5 trang
    if (params.accountId) {
      const cutoff = new Date(Date.now() - 45_000);
      const recentDup = await db
        .select({ id: learnerInteractions.id })
        .from(learnerInteractions)
        .where(
          and(
            eq(learnerInteractions.accountId, params.accountId),
            eq(learnerInteractions.interactionType, params.interactionType),
            gte(learnerInteractions.createdAt, cutoff)
          )
        )
        .limit(3);

      if (recentDup.length >= 2 && params.interactionType === 'COURSE_VIEW') {
        return { recorded: false };
      }
    }

    const defaultWeight =
      params.interactionType === 'RECOMMENDATION_CLICK'
        ? 1.8
        : params.interactionType === 'ADVISOR_INQUIRY'
          ? 1.5
          : params.interactionType === 'SEARCH_QUERY'
            ? 1.3
            : params.interactionType === 'CAREER_GOAL_UPDATE'
              ? 1.6
              : 1.0;

    await db.insert(learnerInteractions).values({
      accountId: params.accountId ?? null,
      interactionType: params.interactionType,
      courseId: resolvedCourseId,
      cohortId: params.cohortId ?? null,
      sessionId: params.sessionId ?? null,
      queryText: cleanedQuery,
      weight: params.weight ?? defaultWeight,
      metadata: params.metadata ?? {},
    });

    return { recorded: true };
  } catch {
    return { recorded: false };
  }
}

/**
 * Bộ xếp hạng dự phòng nội bộ tại Node.js (giữ công thức `0.40 Sem + 0.30 Gap + 0.20 Prereq + 0.10 Behavior`
 * đồng nhất 100% với `apps/ai-service/src/recommendation/engine.py`).
 */
function rankCoursesLocallyFallback(params: {
  learner: {
    careerGoal: string;
    bio: string;
    cvHeadline: string;
    cvObjective: string;
    cvSkills: string[];
    cvProjectsText: string;
    skillMasteryByCode: Record<string, number>;
    enrolledCourseIds: number[];
    completedCourseIds: number[];
    interactions: Array<{
      interactionType: string;
      courseId: number | null;
      queryText: string | null;
      weight: number;
      ageHours: number;
    }>;
  };
  courses: Array<{
    id: number;
    slug: string;
    title: string;
    categoryName: string;
    shortDescription: string;
    thumbnailUrl: string | null;
    difficultyLevel: number;
    syllabusTopics: string[];
    skills: Array<{
      code: string;
      name: string;
      role: 'PREREQUISITE' | 'LEARNING_OUTCOME';
      weight: number;
    }>;
    enrolledStudentsCount: number;
    ratingAvg: number;
    reviewCount: number;
    openingCohort: PersonalizedCourseRecommendationDto['recommendedCohort'];
  }>;
  topK: number;
  excludeEnrolled: boolean;
}): PersonalizedCourseRecommendationDto[] {
  const { learner, courses: allCourses, topK, excludeEnrolled } = params;
  const excluded = excludeEnrolled
    ? new Set([...learner.enrolledCourseIds, ...learner.completedCourseIds])
    : new Set<number>();
  const candidates = allCourses.filter((c) => !excluded.has(c.id));
  const poolCourses = candidates.length > 0 ? candidates : allCourses;

  const rawBlob = `${learner.careerGoal} ${learner.bio} ${learner.cvHeadline} ${learner.cvObjective}`;
  const explicitBeginner = BEGINNER_MARKERS_VI.some((m) => normalizeVi(rawBlob).includes(m));

  const domainMastery: Record<string, number> = {};
  if (!explicitBeginner) {
    const posCv = `${stripNegatedClauses(learner.bio)} ${stripNegatedClauses(learner.cvHeadline)} ${learner.cvSkills.join(' ')} ${learner.cvProjectsText}`;
    for (const d of mapTextToDomains(posCv)) {
      domainMastery[d] = Math.max(domainMastery[d] ?? 0, 0.75);
    }
  }
  for (const [code, score] of Object.entries(learner.skillMasteryByCode)) {
    const normScore = Math.max(0, Math.min(1, Number(score) / 100));
    for (const d of mapTextToDomains(code)) {
      domainMastery[d] = Math.max(domainMastery[d] ?? 0, normScore);
    }
  }
  for (const c of allCourses) {
    if (learner.completedCourseIds.includes(c.id)) {
      for (const d of mapTextToDomains(`${c.title} ${c.slug}`)) {
        domainMastery[d] = Math.max(domainMastery[d] ?? 0, 0.85);
      }
    }
  }

  const hasFoundation =
    (domainMastery.python ?? 0) >= 0.6 ||
    ((domainMastery.python ?? 0) >= 0.45 && (domainMastery.sql ?? 0) >= 0.45) ||
    Math.max(domainMastery.web_basics ?? 0, domainMastery.backend_arch ?? 0) >= 0.65;

  const isBeginner =
    explicitBeginner ||
    (!hasFoundation &&
      learner.cvSkills.length === 0 &&
      learner.completedCourseIds.length === 0 &&
      Math.max(0, ...Object.values(domainMastery)) < 0.55);

  const recentQueries = learner.interactions
    .slice(0, 8)
    .map((ev) => ev.queryText || '')
    .filter(Boolean)
    .join(' ');
  const primaryGoal = (learner.careerGoal || learner.cvObjective || '').trim();
  const targetDomains = mapTextToDomains(`${primaryGoal} ${recentQueries}`);

  const intentText = [
    primaryGoal,
    learner.cvHeadline,
    stripNegatedClauses(learner.bio),
    recentQueries,
  ]
    .map((s) => s.trim())
    .filter(Boolean)
    .join('. ');

  const hasProfileText = Boolean(
    learner.careerGoal.trim() ||
      learner.cvObjective.trim() ||
      learner.cvHeadline.trim() ||
      learner.cvSkills.length > 0
  );

  const learnerVec = intentText ? computeSemanticEmbedding1024(intentText) : null;
  const maxEnrolled = Math.max(10, ...allCourses.map((c) => c.enrolledStudentsCount));

  const results: PersonalizedCourseRecommendationDto[] = poolCourses.map((course) => {
    const outcomes = course.skills.filter((s) => s.role === 'LEARNING_OUTCOME');
    const courseDoc = `${course.title}. ${course.categoryName}. ${course.shortDescription}. ${outcomes.map((s) => s.name).join(', ')}. ${course.syllabusTopics.join(', ')}`;
    const courseDomains = mapTextToDomains(courseDoc);
    const hasExplicitPrereq = course.skills.some((s) => s.role === 'PREREQUISITE');
    const slugTitleNorm = normalizeVi(`${course.slug} ${course.title}`);
    const isFoundational =
      !hasExplicitPrereq &&
      !slugTitleNorm.includes('chuyên sâu') &&
      !slugTitleNorm.includes('hiện đại') &&
      (course.difficultyLevel <= 1 ||
        (slugTitleNorm.includes('python') && slugTitleNorm.includes('sql')));

    let semScore = 0.5;
    if (learnerVec) {
      const cVec = computeSemanticEmbedding1024(courseDoc);
      const rawCos = Math.max(0, cosineSimilarity1024(learnerVec, cVec));
      const domainAlign =
        targetDomains.size > 0 && Array.from(courseDomains).some((d) => targetDomains.has(d))
          ? 1.0
          : targetDomains.size === 0
            ? 0.55
            : 0.25;
      semScore = Math.min(0.99, 0.55 * Math.min(1, rawCos * 2.2) + 0.45 * domainAlign);
    }

    const skillsToGain = (outcomes.length > 0 ? outcomes : course.skills)
      .map((s) => s.name || s.code)
      .filter(Boolean)
      .slice(0, 4);

    const avgExisting =
      courseDomains.size > 0
        ? Array.from(courseDomains).reduce((acc, d) => acc + (domainMastery[d] ?? 0), 0) /
          courseDomains.size
        : 0;
    const directHit = Array.from(courseDomains).some((d) => targetDomains.has(d));
    const goalMult = directHit
      ? 1.0
      : isBeginner && isFoundational && targetDomains.size > 0
        ? 0.92
        : targetDomains.size === 0
          ? 0.7
          : 0.35;
    const gapScore = Math.max(0, Math.min(1, (1 - avgExisting) * goalMult));

    let prereqScore = 0.7;
    let prereqOk = true;
    let prereqNote = 'Phù hợp với lộ trình hiện tại của bạn.';
    if (isFoundational) {
      if (avgExisting >= 0.72 && !isBeginner) {
        prereqScore = 0.18;
        prereqNote = 'Bạn đã nắm vững kiến thức nền tảng này, nên ưu tiên khóa chuyên sâu tiếp theo.';
      } else if (isBeginner) {
        prereqScore = 1.0;
        prereqNote = 'Không yêu cầu nền tảng trước — bước khởi đầu chuẩn xác nhất.';
      }
    } else if (isBeginner) {
      prereqScore = 0.12;
      prereqOk = false;
      prereqNote = 'Khóa chuyên sâu yêu cầu nền tảng Python/SQL trước để đạt hiệu quả tốt nhất.';
    } else {
      prereqScore = 0.95;
      prereqNote = 'Bạn đã đáp ứng nền tảng tiên quyết để vào thẳng lộ trình chuyên sâu này.';
    }

    const popPart =
      0.5 * Math.min(1, course.enrolledStudentsCount / maxEnrolled) +
      0.5 * Math.max(0, Math.min(1, (course.ratingAvg - 3.5) / 1.5));
    let interAccum = 0;
    let matchedBeh = false;
    for (const ev of learner.interactions) {
      const decay = Math.exp(-Math.max(0, ev.ageHours) / 72);
      const w = Math.max(0.2, Math.min(3, ev.weight || 1)) * decay;
      if (ev.courseId && ev.courseId === course.id) {
        interAccum += 0.55 * w;
        matchedBeh = true;
      } else if (ev.queryText) {
        const qDomains = mapTextToDomains(ev.queryText);
        if (Array.from(qDomains).some((d) => courseDomains.has(d))) {
          interAccum += 0.48 * w;
          matchedBeh = true;
        }
      }
    }
    const behScore = matchedBeh
      ? Math.min(1, 0.78 * (1 - Math.exp(-interAccum)) + 0.22 * popPart)
      : 0.35 * popPart;

    const [wSem, wGap, wPre, wBeh] =
      !hasProfileText && matchedBeh ? [0.3, 0.2, 0.15, 0.35] : [0.4, 0.3, 0.2, 0.1];
    let finalScore = wSem * semScore + wGap * gapScore + wPre * prereqScore + wBeh * behScore;
    if (isBeginner && !prereqOk) {
      finalScore *= 0.68;
    }
    finalScore = Math.max(0.05, Math.min(0.99, finalScore));
    const matchScorePct = Math.max(55, Math.min(98, Math.round(52 + finalScore * 46)));

    const stage: PersonalizedCourseRecommendationDto['recommendationStage'] =
      isBeginner && isFoundational
        ? 'FOUNDATION_START'
        : !isFoundational && prereqOk && (learner.completedCourseIds.length > 0 || !isBeginner)
          ? 'CAREER_ADVANCEMENT'
          : matchedBeh && !hasProfileText
            ? 'TRENDING_EXPLORATION'
            : 'SKILL_GAP_BRIDGE';

    const stageBadgeVi =
      stage === 'FOUNDATION_START'
        ? 'Nền tảng khởi đầu'
        : stage === 'CAREER_ADVANCEMENT'
          ? 'Bước tiến cấp tiếp theo'
          : stage === 'TRENDING_EXPLORATION'
            ? 'Khớp mối quan tâm gần đây'
            : 'Bù đắp kỹ năng trọng tâm';

    const shortGoal = (learner.careerGoal || learner.cvObjective || '').trim().slice(0, 75);
    const gainText = skillsToGain.slice(0, 3).join(', ') || course.categoryName;
    const explanationVi =
      stage === 'FOUNDATION_START'
        ? shortGoal
          ? `Bước khởi đầu vững chắc nhất cho mục tiêu "${shortGoal}": trang bị trọn bộ nền tảng ${gainText} trước khi tiến lên chuyên sâu.`
          : `Lộ trình nền tảng dễ tiếp cận dành cho người mới bắt đầu, giúp bạn nắm chắc ${gainText} qua dự án thực hành.`
        : stage === 'CAREER_ADVANCEMENT'
          ? `Bạn đã có nền tảng phù hợp nên có thể tiến thẳng lên khóa chuyên sâu này để làm chủ ${gainText}${shortGoal ? `, bám sát mục tiêu "${shortGoal}"` : ''}.`
          : shortGoal
            ? `Khớp cao với mục tiêu "${shortGoal}" và trực tiếp bù đắp nhóm kỹ năng trọng tâm: ${gainText}.`
            : `Chương trình thực chiến giúp bạn bổ sung nhóm kỹ năng ${gainText}.`;

    return {
      courseId: String(course.id),
      slug: course.slug,
      title: course.title,
      category: course.categoryName,
      shortDescription: course.shortDescription,
      thumbnailUrl: course.thumbnailUrl,
      difficultyLevel: course.difficultyLevel,
      ratingAvg: course.ratingAvg,
      reviewCount: course.reviewCount,
      enrolledStudentsCount: course.enrolledStudentsCount,
      rawScore: Number(finalScore.toFixed(4)),
      matchScorePct,
      recommendationStage: stage,
      stageBadgeVi,
      scoreBreakdown: {
        semanticFitPct: Math.round(semScore * 100),
        skillGapPct: Math.round(gapScore * 100),
        prerequisiteFitPct: Math.round(prereqScore * 100),
        behaviorAffinityPct: Math.round(behScore * 100),
      },
      targetSkillsToGain: skillsToGain,
      prerequisiteStatus: {
        satisfied: prereqOk,
        summaryVi: prereqNote,
      },
      explanationVi,
      recommendedCohort: course.openingCohort,
    };
  });

  return results
    .sort((a, b) => b.rawScore - a.rawScore || b.ratingAvg - a.ratingAvg)
    .slice(0, Math.max(1, topK));
}

export async function getPersonalizedCourseRecommendations(params: {
  accountId: number;
  topK?: number;
  excludeEnrolled?: boolean;
  correlationId?: string;
}): Promise<{
  recommendations: PersonalizedCourseRecommendationDto[];
  learnerContext: LearnerRecommendationContextDto;
}> {
  const { accountId, topK = 4, excludeEnrolled = true, correlationId } = params;

  const [
    publishedCourses,
    allCategories,
    allCourseSkills,
    allSkills,
    allCohorts,
    allReviews,
    [profile],
    userSkillRows,
    userEnrollments,
  ] = await Promise.all([
    db.select().from(courses).where(eq(courses.status, 'PUBLISHED')),
    db.select().from(categories),
    db.select().from(courseSkills),
    db.select().from(skills),
    db.select().from(cohorts),
    db.select().from(courseReviews).where(eq(courseReviews.isPublic, true)),
    db.select().from(userProfiles).where(eq(userProfiles.accountId, accountId)).limit(1),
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
      .select({
        cohortId: enrollments.cohortId,
        status: enrollments.status,
        finalExamPassed: enrollments.finalExamPassed,
      })
      .from(enrollments)
      .where(
        and(
          eq(enrollments.accountId, accountId),
          inArray(enrollments.status, ['ACTIVE', 'COMPLETED'])
        )
      ),
  ]);

  let interactionRows: Array<typeof learnerInteractions.$inferSelect> = [];
  try {
    interactionRows = await db
      .select()
      .from(learnerInteractions)
      .where(eq(learnerInteractions.accountId, accountId))
      .orderBy(desc(learnerInteractions.createdAt))
      .limit(25);
  } catch {
    interactionRows = [];
  }

  const categoryMap = new Map(allCategories.map((c) => [c.id, c.name]));
  const skillMap = new Map(allSkills.map((s) => [s.id, s]));
  const cohortById = new Map(allCohorts.map((c) => [c.id, c]));

  const enrolledCourseIdSet = new Set<number>();
  const completedCourseIdSet = new Set<number>();
  for (const enr of userEnrollments) {
    const ch = cohortById.get(enr.cohortId);
    if (!ch) continue;
    if (enr.status === 'COMPLETED' || enr.finalExamPassed) {
      completedCourseIdSet.add(ch.courseId);
    } else {
      enrolledCourseIdSet.add(ch.courseId);
    }
  }

  const cvObj = (profile?.cvParsedData ?? {}) as {
    headline?: string;
    careerObjective?: string;
    skills?: string[];
    externalSkills?: string[];
    projects?: Array<{ name?: string; techStack?: string }>;
  };
  const cvSkills = Array.from(
    new Set([
      ...(Array.isArray(cvObj.skills) ? cvObj.skills : []),
      ...(Array.isArray(cvObj.externalSkills) ? cvObj.externalSkills : []),
    ])
  ).filter((s) => typeof s === 'string' && s.trim().length > 0);

  const cvProjectsText = Array.isArray(cvObj.projects)
    ? cvObj.projects
        .map((p) => `${p?.name || ''} ${p?.techStack || ''}`.trim())
        .filter(Boolean)
        .join('; ')
    : '';

  const skillMasteryByCode: Record<string, number> = {};
  for (const sr of userSkillRows) {
    const score = normalizeMasteryScore(sr.masteryScore);
    skillMasteryByCode[sr.code] = score;
    skillMasteryByCode[sr.name] = score;
  }

  const nowMs = Date.now();
  const formattedInteractions = interactionRows.map((row) => ({
    interactionType: row.interactionType,
    courseId: row.courseId ?? null,
    queryText: row.queryText ?? null,
    weight: Number(row.weight ?? 1.0),
    ageHours: Math.max(0, Number(((nowMs - row.createdAt.getTime()) / 3_600_000).toFixed(2))),
  }));

  const candidateCourses = publishedCourses.map((c) => {
    const cSkills = allCourseSkills
      .filter((cs) => cs.courseId === c.id)
      .map((cs) => {
        const sk = skillMap.get(cs.skillId);
        return {
          code: sk?.code || String(cs.skillId),
          name: sk?.name || '',
          role: cs.skillRole as 'PREREQUISITE' | 'LEARNING_OUTCOME',
          weight: Number(cs.targetWeight ?? 1.0),
        };
      });

    const cCohorts = allCohorts
      .filter((ch) => ch.courseId === c.id)
      .sort((a, b) => {
        const ord = (st: string) => (st === 'OPENING' ? 1 : st === 'ONGOING' ? 2 : 3);
        return ord(a.status) - ord(b.status);
      });
    const totalCourseEnrolled = cCohorts.reduce((acc, ch) => acc + (ch.enrolledCount ?? 0), 0);
    const openCh = cCohorts.find(
      (ch) =>
        (ch.status === 'OPENING' || ch.status === 'ONGOING') &&
        (ch.enrolledCount ?? 0) < (ch.maxSeats ?? 35)
    );
    const scheduleInfo = openCh ? formatScheduleLabels(openCh.scheduleSlots || []) : null;

    const cRevs = allReviews.filter((r) => r.courseId === c.id);
    const ratingAvg =
      cRevs.length > 0
        ? Number((cRevs.reduce((s, r) => s + r.rating, 0) / cRevs.length).toFixed(1))
        : 4.9;

    const syllabusArr = Array.isArray(c.syllabusTemplate) ? c.syllabusTemplate : [];
    const syllabusTopics = syllabusArr
      .map((item: any) => String(item?.title || '').trim())
      .filter(Boolean);

    return {
      id: c.id,
      slug: c.slug,
      title: c.title,
      categoryName: categoryMap.get(c.categoryId) || 'Công nghệ & AI',
      shortDescription: c.shortDescription,
      descriptionMd: c.descriptionMd,
      thumbnailUrl: c.thumbnailUrl ?? null,
      difficultyLevel: c.difficultyLevel,
      syllabusTopics,
      skills: cSkills,
      enrolledStudentsCount: totalCourseEnrolled,
      ratingAvg,
      reviewCount: cRevs.length,
      openingCohort: openCh
        ? {
            id: String(openCh.id),
            code: openCh.code,
            name: openCh.name,
            startDate: openCh.startDate,
            tuitionVnd: openCh.tuitionVnd,
            scheduleLabel: scheduleInfo?.scheduleLabel || '',
            remainingSeats: Math.max(0, (openCh.maxSeats ?? 35) - (openCh.enrolledCount ?? 0)),
          }
        : null,
    };
  });

  const learnerPayload = {
    accountId,
    fullName: profile?.fullName || '',
    careerGoal: profile?.careerGoal || '',
    bio: profile?.bio || '',
    cvHeadline: cvObj.headline || '',
    cvObjective: cvObj.careerObjective || '',
    cvSkills,
    cvProjectsText,
    skillMasteryByCode,
    enrolledCourseIds: Array.from(enrolledCourseIdSet),
    completedCourseIds: Array.from(completedCourseIdSet),
    interactions: formattedInteractions,
  };

  let recommendations: PersonalizedCourseRecommendationDto[] | null = null;
  let engineSource: LearnerRecommendationContextDto['engineSource'] = 'LOCAL_HYBRID_V2';

  try {
    const aiRes = await aiServiceClient.recommendCourses(
      {
        learner: learnerPayload,
        courses: candidateCourses,
        topK,
        mode: 'v2',
        excludeEnrolled,
      },
      correlationId
    );
    if (Array.isArray(aiRes?.recommendations) && aiRes.recommendations.length > 0) {
      recommendations = aiRes.recommendations;
      engineSource = 'AI_SERVICE_NEURAL_V2';
    }
  } catch {
    // Fallback an toàn về bộ tính Hybrid V2 nội bộ trên Node.js
  }

  if (!recommendations) {
    recommendations = rankCoursesLocallyFallback({
      learner: learnerPayload,
      courses: candidateCourses,
      topK,
      excludeEnrolled,
    });
  }

  const effectiveGoal = (profile?.careerGoal || cvObj.careerObjective || '').trim();

  return {
    recommendations,
    learnerContext: {
      hasCareerGoal: effectiveGoal.length > 0,
      careerGoal: effectiveGoal,
      bio: (profile?.bio || cvObj.headline || '').trim(),
      completedCoursesCount: completedCourseIdSet.size,
      enrolledCoursesCount: enrolledCourseIdSet.size,
      trackedInteractionsCount: formattedInteractions.length,
      cvSkillsCount: cvSkills.length,
      engineSource,
    },
  };
}
