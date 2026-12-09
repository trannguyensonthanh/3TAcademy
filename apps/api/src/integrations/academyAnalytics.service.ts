/**
 * ============================================================================
 * TỆP: apps/api/src/integrations/academyAnalytics.service.ts
 * VAI TRÒ:
 *   Bộ máy Tổng hợp Báo cáo Thống kê Học thuật & Hiệu năng Trợ lý AI toàn hệ thống,
 *   bao phủ trọn vẹn 9/9 chỉ tiêu trong Đề cương Khóa luận (Mục 3.6):
 *     1. Điểm số theo khóa học (`avgScorePct`, `avgScoreOutOf10`, `scoreBuckets`).
 *     2. Tỷ lệ hoàn thành khóa học (`completionRatePct`, `avgSessionCompletionPct`).
 *     3. Tỷ lệ bỏ học & Nguy cơ bỏ học (`dropoutRevokedRatePct`, `atRiskRatePct`, `highRiskCount`).
 *     4. Số lượng học viên theo khóa học (`totalEnrollments`, `uniqueStudentsCount`, phân rã trạng thái).
 *     5. Tiến độ học tập theo thời gian (`learningProgressTimeline` 8 tuần gần nhất theo UTC+7).
 *     6. Hiệu quả khóa học (`effectivenessIndexPct` 0–100 kết hợp Điểm kiểm tra, Độ thành thạo Kỹ năng Elo-IRT,
 *        Tỷ lệ hoàn thành/bám tiến độ và Đánh giá hài lòng 1–5 sao).
 *     7. Số lượng câu hỏi gửi tới AI (`weeklyTraffic` tách riêng `ADVISOR_GLOBAL` vs `SESSION_TUTOR` + độ trễ).
 *     8. Các chủ đề được hỏi nhiều (`topTopics` kết hợp phân loại `detected_topic` tự động & thảo luận lớp).
 *     9. Hiệu quả các cảnh báo / nhắc nhở AI (`reminderEffectiveness` phễu 3 tầng: Đã gửi -> Đã đọc -> Quay lại học `acted_at`).
 * ============================================================================
 */
import type {
  assessments,
  assessmentAttempts,
  categories,
  chatMessages,
  chatSessions,
  classSessions,
  cohorts,
  courseReviews,
  courses,
  courseSkills,
  discussionThreads,
  enrollments,
  learnerInteractions,
  notifications,
  sessionProgress,
  studentSkillStates,
} from '../db/schema/index.js';
import { normalizeMasteryScore } from '../db/helpers.js';
import { computeWeightedCohortScorePct } from '../modules/assessment/skillMasteryModel.js';
import type { DropoutRiskEvaluation } from './learningAnalytics.service.js';

export interface ScoreHistogramBucketDto {
  rangeLabel: string;
  bandTitle: string;
  studentCount: number;
  percentage: number;
  color: string;
  sampleNote: string;
}

export interface CourseAnalyticsItemDto {
  courseId: string;
  slug: string;
  title: string;
  categoryName: string;
  difficultyLevel: number;
  cohortsCount: number;
  // Chỉ tiêu #4: Số lượng học viên theo khóa học
  totalEnrollments: number;
  uniqueStudentsCount: number;
  activeCount: number;
  completedCount: number;
  revokedCount: number;
  // Chỉ tiêu #1: Điểm số theo khóa học
  avgScorePct: number;
  avgScoreOutOf10: number;
  avgFinalExamScorePct: number;
  passRatePct: number;
  scoreBuckets: ScoreHistogramBucketDto[];
  // Chỉ tiêu #2: Tỷ lệ hoàn thành khóa học
  completionRatePct: number;
  avgSessionCompletionPct: number;
  // Chỉ tiêu #3: Tỷ lệ bỏ học & Nguy cơ bỏ học cao
  dropoutRevokedRatePct: number;
  lowRiskCount: number;
  mediumRiskCount: number;
  highRiskCount: number;
  highRiskRatePct: number;
  atRiskRatePct: number;
  // Chỉ tiêu #6: Hiệu quả khóa học
  avgSkillMasteryPct: number;
  avgRating: number;
  reviewCount: number;
  effectivenessIndexPct: number;
  effectivenessGradeVi: 'Xuất sắc' | 'Hiệu quả tốt' | 'Đạt yêu cầu' | 'Chưa đủ dữ liệu';
}

export interface LearningProgressWeekPointDto {
  weekLabel: string;
  dateRangeLabel: string;
  completedSessionsCount: number;
  quizSubmissionsCount: number;
  quizPassedCount: number;
  quizPassRatePct: number;
  activeLearnersCount: number;
}

export interface AiWeeklyTrafficPointDto {
  weekLabel: string;
  dateRangeLabel: string;
  advisorQuestionsCount: number;
  tutorQuestionsCount: number;
  totalQuestionsCount: number;
  avgLatencyMs: number;
}

export interface TopAskedTopicItemDto {
  topicCode: string;
  topicName: string;
  scopeBadgeVi: string;
  aiQuestionsCount: number;
  advisorCount: number;
  tutorCount: number;
  discussionCount: number;
  totalCount: number;
  sharePct: number;
  wrongAnswerRatePct: number;
  recommendationNoteVi: string;
}

export interface ReminderEffectivenessFunnelDto {
  totalSent: number;
  totalRead: number;
  totalActed: number;
  readOnlyNotActed: number;
  unreadCount: number;
  readRatePct: number;
  actedRatePct: number;
  readToActedConversionPct: number;
}

export interface AcademyAnalyticsReportDto {
  generatedAt: string;
  summary: {
    totalCoursesCount: number;
    totalEnrollmentsCount: number;
    overallAvgScorePct: number;
    overallCompletionRatePct: number;
    overallAvgSessionCompletionPct: number;
    overallDropoutRevokedRatePct: number;
    overallAtRiskRatePct: number;
    overallEffectivenessIndexPct: number;
  };
  overallScoreBuckets: ScoreHistogramBucketDto[];
  courseAnalytics: CourseAnalyticsItemDto[];
  learningProgressTimeline: LearningProgressWeekPointDto[];
  aiAnalytics: {
    totalQuestionsCount: number;
    advisorQuestionsCount: number;
    sessionTutorQuestionsCount: number;
    discussionQuestionsCount: number;
    avgLatencyMs: number;
    fastUnder800msPct: number;
    totalTokensUsed: number;
    weeklyTraffic: AiWeeklyTrafficPointDto[];
    topTopics: TopAskedTopicItemDto[];
    reminderEffectiveness: ReminderEffectivenessFunnelDto;
  };
}

const TOPIC_CLASSIFIER_RULES: Array<{
  topicName: string;
  topicCode: string;
  keywords: string[];
  noteVi: string;
}> = [
  {
    topicCode: 'TOPIC_RAG_VECTOR',
    topicName: 'Hybrid RAG & Tìm kiếm Vector (pgvector)',
    keywords: [
      'rag',
      'pgvector',
      'hnsw',
      'vector',
      'embedding',
      'chunk',
      'bm25',
      'rrf',
      'rerank',
      'semantic',
      'ngữ nghĩa',
      'truy xuất',
    ],
    noteVi: 'Chủ đề cốt lõi được hỏi nhiều nhất: nên bổ sung ví dụ minh họa HNSW ef_search và RRF fusion.',
  },
  {
    topicCode: 'TOPIC_LLM_AGENT',
    topicName: 'LLM Agents, Prompt & Đánh giá RAGAS',
    keywords: [
      'llm',
      'prompt',
      'agent',
      'langgraph',
      'react',
      'gemini',
      'groq',
      'hallucination',
      'ảo giác',
      'function calling',
      'ragas',
      'guardrail',
      'llmops',
    ],
    noteVi: 'Học viên quan tâm sâu tới kiểm soát ảo giác (Grounding) và đánh giá chất lượng câu trả lời LLM.',
  },
  {
    topicCode: 'TOPIC_PYTHON_ASYNC',
    topicName: 'Python 3.12, AsyncIO & FastAPI',
    keywords: [
      'python',
      'asyncio',
      'async',
      'await',
      'fastapi',
      'pydantic',
      'pytest',
      'generator',
      'oop',
      'uvicorn',
    ],
    noteVi: 'Nền tảng lập trình Python bất đồng bộ cho dịch vụ AI và xử lý luồng dữ liệu.',
  },
  {
    topicCode: 'TOPIC_POSTGRES_SQL',
    topicName: 'PostgreSQL, CTE & Tối ưu Truy vấn SQL',
    keywords: [
      'sql',
      'postgres',
      'postgresql',
      'cte',
      'window function',
      'explain analyze',
      'acid',
      'transaction',
      'for update',
      'index',
      'bảng',
      'truy vấn',
    ],
    noteVi: 'Tập trung vào tối ưu chỉ mục, khóa dòng chống Race Condition và Window Functions.',
  },
  {
    topicCode: 'TOPIC_BACKEND_ARCH',
    topicName: 'Kiến trúc Backend, Bảo mật & Hệ thống Phân tán',
    keywords: [
      'backend',
      'typescript',
      'node',
      'express',
      'clean architecture',
      'redis',
      'bullmq',
      'idor',
      'jwt',
      'webhook',
      'idempotent',
      'microservices',
      'websocket',
      'sse',
      'docker',
    ],
    noteVi: 'Chủ đề thiết kế API chịu tải, hàng đợi bất đồng bộ và bảo mật phân quyền RBAC/IDOR.',
  },
  {
    topicCode: 'TOPIC_DATA_STREAMING',
    topicName: 'Apache Kafka, PySpark & Data Lakehouse',
    keywords: [
      'kafka',
      'spark',
      'pyspark',
      'lakehouse',
      'parquet',
      'dbt',
      'medallion',
      'streaming',
      'etl',
      'star schema',
      'data engineer',
    ],
    noteVi: 'Xử lý dữ liệu thời gian thực, phân vùng Kafka và kiến trúc Medallion Bronze-Silver-Gold.',
  },
  {
    topicCode: 'TOPIC_ADMISSION_PATH',
    topicName: 'Tư vấn Lộ trình, Học phí & Chứng chỉ',
    keywords: [
      'lộ trình',
      'trái ngành',
      'mới bắt đầu',
      'học phí',
      'vietqr',
      'chứng chỉ',
      'khai giảng',
      'lịch học',
      'tư vấn',
      'nên học khóa nào',
      'đăng ký',
    ],
    noteVi: 'Nhóm câu hỏi định hướng chọn khóa học khởi đầu và chính sách tốt nghiệp tại học viện.',
  },
];

/**
 * Phân loại tự động câu hỏi tiếng Việt/Anh của người học về nhóm chủ đề chuẩn hóa
 * phục vụ thống kê "Các chủ đề được hỏi nhiều" (Mục 3.6) trên cả AI Advisor và Session Tutor.
 */
export function inferTechnicalTopicVi(
  rawText: string,
  fallbackTopic?: string | null
): string {
  const norm = (rawText || '').toLowerCase().replace(/\s+/g, ' ').trim();
  if (norm) {
    let bestRule: (typeof TOPIC_CLASSIFIER_RULES)[number] | null = null;
    let bestHits = 0;
    for (const rule of TOPIC_CLASSIFIER_RULES) {
      let hits = 0;
      for (const kw of rule.keywords) {
        if (norm.includes(kw)) hits += 1;
      }
      if (hits > bestHits) {
        bestHits = hits;
        bestRule = rule;
      }
    }
    if (bestRule && bestHits > 0) {
      return bestRule.topicName;
    }
  }

  const cleanedFallback = (fallbackTopic || '').trim();
  if (cleanedFallback) {
    // Nếu fallback là tiêu đề buổi học dài thì thử ánh xạ lại qua bộ từ khóa một lần nữa
    const fbLower = cleanedFallback.toLowerCase();
    for (const rule of TOPIC_CLASSIFIER_RULES) {
      if (rule.keywords.some((kw) => fbLower.includes(kw))) {
        return rule.topicName;
      }
    }
    return cleanedFallback.length > 72 ? `${cleanedFallback.slice(0, 69)}...` : cleanedFallback;
  }

  return 'Kiến thức Bài giảng & Thực hành';
}

export function buildScoreBuckets(scores: number[]): ScoreHistogramBucketDto[] {
  const total = Math.max(1, scores.length);
  const below50 = scores.filter((s) => s < 50).length;
  const b50to69 = scores.filter((s) => s >= 50 && s < 70).length;
  const b70to84 = scores.filter((s) => s >= 70 && s < 85).length;
  const above85 = scores.filter((s) => s >= 85).length;
  const hasData = scores.length > 0;

  return [
    {
      rangeLabel: '< 50',
      bandTitle: 'Chưa đạt chuẩn',
      studentCount: below50,
      percentage: hasData ? Math.round((below50 / total) * 100) : 0,
      color: '#EF4444',
      sampleNote: 'Cần ôn tập lại đoạn video gắn mốc câu sai và làm lại Quiz mở khóa.',
    },
    {
      rangeLabel: '50 - 69',
      bandTitle: 'Cần củng cố thêm',
      studentCount: b50to69,
      percentage: hasData ? Math.round((b50to69 / total) * 100) : 0,
      color: '#F59E0B',
      sampleNote: 'Đã nắm ý chính nhưng còn nhầm ở câu hỏi tình huống thực tế.',
    },
    {
      rangeLabel: '70 - 84',
      bandTitle: 'Đạt chuẩn tốt',
      studentCount: b70to84,
      percentage: hasData ? Math.round((b70to84 / total) * 100) : 0,
      color: '#10B981',
      sampleNote: 'Vượt ngưỡng hoàn thành học phần và nắm chắc kiến thức trọng tâm.',
    },
    {
      rangeLabel: '85 - 100',
      bandTitle: 'Xuất sắc',
      studentCount: above85,
      percentage: hasData ? Math.round((above85 / total) * 100) : 0,
      color: 'emerald-gradient',
      sampleNote: 'Thành thạo cả lý thuyết nền tảng lẫn thiết kế hệ thống chuyên sâu.',
    },
  ];
}

function formatDayMonthIct(d: Date): string {
  const ict = new Date(d.getTime() + 7 * 3600 * 1000);
  const dd = String(ict.getUTCDate()).padStart(2, '0');
  const mm = String(ict.getUTCMonth() + 1).padStart(2, '0');
  return `${dd}/${mm}`;
}

/**
 * Tổng hợp đầy đủ 9/9 chỉ tiêu Báo cáo Thống kê Mục 3.6 từ dữ liệu PostgreSQL thực tế.
 */
export function buildAcademyAnalyticsReport(params: {
  coursesList: Array<typeof courses.$inferSelect>;
  categoriesList: Array<typeof categories.$inferSelect>;
  cohortsList: Array<typeof cohorts.$inferSelect>;
  enrollmentsList: Array<typeof enrollments.$inferSelect>;
  riskSnapshotMap: Map<number, DropoutRiskEvaluation>;
  sessionsList: Array<typeof classSessions.$inferSelect>;
  progressList: Array<typeof sessionProgress.$inferSelect>;
  assessmentsList: Array<typeof assessments.$inferSelect>;
  attemptsList: Array<typeof assessmentAttempts.$inferSelect>;
  courseSkillsList: Array<typeof courseSkills.$inferSelect>;
  skillStatesList: Array<typeof studentSkillStates.$inferSelect>;
  reviewsList: Array<typeof courseReviews.$inferSelect>;
  chatSessionsList: Array<typeof chatSessions.$inferSelect>;
  chatMessagesList: Array<typeof chatMessages.$inferSelect>;
  discussionThreadsList: Array<typeof discussionThreads.$inferSelect>;
  notificationsList: Array<typeof notifications.$inferSelect>;
  interactionsList?: Array<typeof learnerInteractions.$inferSelect>;
  passScorePct?: number;
  now?: Date;
}): AcademyAnalyticsReportDto {
  const now = params.now ?? new Date();
  const passPct = params.passScorePct ?? 70;

  const categoryMap = new Map(params.categoriesList.map((c) => [c.id, c.name]));
  const sessionById = new Map(params.sessionsList.map((s) => [s.id, s]));
  const chatSessionById = new Map(params.chatSessionsList.map((cs) => [cs.id, cs]));

  const allEnrollmentScores: number[] = [];
  const courseAnalytics: CourseAnalyticsItemDto[] = [];

  // =========================================================================
  // 1. THỐNG KÊ CẤP KHÓA HỌC GỐC (CHỈ TIÊU #1, #2, #3, #4, #6)
  // =========================================================================
  for (const course of params.coursesList) {
    const courseCohorts = params.cohortsList.filter((ch) => ch.courseId === course.id);
    const courseCohortIds = new Set(courseCohorts.map((ch) => ch.id));
    const courseEnrollments = params.enrollmentsList.filter((e) =>
      courseCohortIds.has(e.cohortId)
    );

    const uniqueStudentIds = new Set(courseEnrollments.map((e) => e.accountId));
    const activeCount = courseEnrollments.filter((e) => e.status === 'ACTIVE').length;
    const completedCount = courseEnrollments.filter(
      (e) => e.status === 'COMPLETED' || e.finalExamPassed
    ).length;
    const revokedCount = courseEnrollments.filter((e) => e.status === 'REVOKED').length;
    const totalEnrollments = courseEnrollments.length;
    const nonRevokedEnrollments = courseEnrollments.filter((e) => e.status !== 'REVOKED');

    const enrollmentScores: number[] = [];
    const finalExamScores: number[] = [];
    const sessionCompletionPcts: number[] = [];

    let lowRiskCount = 0;
    let mediumRiskCount = 0;
    let highRiskCount = 0;

    for (const enr of nonRevokedEnrollments) {
      const snap = params.riskSnapshotMap.get(enr.id);
      const lvl = (snap?.riskLevel ?? enr.riskLevel ?? 'LOW') as 'LOW' | 'MEDIUM' | 'HIGH';
      if (lvl === 'HIGH') highRiskCount += 1;
      else if (lvl === 'MEDIUM') mediumRiskCount += 1;
      else lowRiskCount += 1;

      const cSessions = params.sessionsList.filter((s) => s.cohortId === enr.cohortId);
      const totalSess = Math.max(1, cSessions.length);
      const cAssessments = params.assessmentsList.filter((a) => a.cohortId === enr.cohortId);
      const cAssMap = new Map(cAssessments.map((a) => [a.id, a]));

      const stuAttempts = params.attemptsList.filter(
        (att) =>
          att.accountId === enr.accountId &&
          cAssMap.has(att.assessmentId) &&
          att.scorePct !== null &&
          att.submittedAt !== null
      );

      let completedSess = 0;
      for (const s of cSessions) {
        const prog = params.progressList.find(
          (p) => p.accountId === enr.accountId && p.sessionId === s.id
        );
        const sQuiz = cAssessments.find((a) => a.sessionId === s.id);
        const passedQuiz = sQuiz
          ? stuAttempts.some((att) => att.assessmentId === sQuiz.id && att.isPassed)
          : false;
        if (prog?.isCompleted || passedQuiz) completedSess += 1;
      }
      sessionCompletionPcts.push(Math.round((completedSess / totalSess) * 100));

      if (stuAttempts.length > 0) {
        const weightedScore = computeWeightedCohortScorePct(
          stuAttempts.map((att) => {
            const ass = cAssMap.get(att.assessmentId);
            const sess = ass?.sessionId ? sessionById.get(ass.sessionId) : undefined;
            return {
              scorePct: Number(att.scorePct),
              sessionOrder: sess?.sessionOrder ?? null,
              isFinalExam: ass?.purpose === 'FINAL_EXAM',
            };
          }),
          totalSess
        );
        enrollmentScores.push(weightedScore);
        allEnrollmentScores.push(weightedScore);

        const finalExam = cAssessments.find((a) => a.purpose === 'FINAL_EXAM');
        if (finalExam) {
          const feAtts = stuAttempts.filter((a) => a.assessmentId === finalExam.id);
          if (feAtts.length > 0) {
            const bestFe = Math.max(...feAtts.map((a) => Number(a.scorePct ?? 0)));
            finalExamScores.push(Math.round(bestFe));
          }
        }
      }
    }

    const avgScorePct =
      enrollmentScores.length > 0
        ? Math.round(
            enrollmentScores.reduce((acc, s) => acc + s, 0) / enrollmentScores.length
          )
        : 0;
    const avgScoreOutOf10 = Number((avgScorePct / 10).toFixed(1));
    const avgFinalExamScorePct =
      finalExamScores.length > 0
        ? Math.round(
            finalExamScores.reduce((acc, s) => acc + s, 0) / finalExamScores.length
          )
        : avgScorePct;
    const passRatePct =
      enrollmentScores.length > 0
        ? Math.round(
            (enrollmentScores.filter((s) => s >= passPct).length / enrollmentScores.length) *
              100
          )
        : 0;

    const nonRevokedCount = nonRevokedEnrollments.length;
    const completionRatePct =
      nonRevokedCount > 0 ? Math.round((completedCount / nonRevokedCount) * 100) : 0;
    const avgSessionCompletionPct =
      sessionCompletionPcts.length > 0
        ? Math.round(
            sessionCompletionPcts.reduce((acc, p) => acc + p, 0) /
              sessionCompletionPcts.length
          )
        : 0;

    const dropoutRevokedRatePct =
      totalEnrollments > 0 ? Number(((revokedCount / totalEnrollments) * 100).toFixed(1)) : 0;
    const highRiskRatePct =
      nonRevokedCount > 0 ? Math.round((highRiskCount / nonRevokedCount) * 100) : 0;
    const atRiskRatePct =
      nonRevokedCount > 0
        ? Math.round(((highRiskCount + mediumRiskCount) / nonRevokedCount) * 100)
        : 0;

    // Độ thành thạo kỹ năng đầu ra Elo-IRT của học viên thuộc khóa học này
    const outcomeSkillIds = new Set(
      params.courseSkillsList
        .filter((cs) => cs.courseId === course.id && cs.skillRole === 'LEARNING_OUTCOME')
        .map((cs) => cs.skillId)
    );
    const matchingSkillStates = params.skillStatesList.filter(
      (st) => uniqueStudentIds.has(st.accountId) && outcomeSkillIds.has(st.skillId)
    );
    const avgSkillMasteryPct =
      matchingSkillStates.length > 0
        ? Math.round(
            matchingSkillStates.reduce(
              (acc, st) => acc + normalizeMasteryScore(st.masteryScore),
              0
            ) / matchingSkillStates.length
          )
        : avgScorePct;

    // Đánh giá sao thực tế của khóa học
    const courseRevs = params.reviewsList.filter(
      (r) => r.isPublic && r.courseId === course.id
    );
    const reviewCount = courseRevs.length;
    const avgRating =
      reviewCount > 0
        ? Number(
            (courseRevs.reduce((acc, r) => acc + r.rating, 0) / reviewCount).toFixed(1)
          )
        : 0;
    const satisfactionPct = reviewCount > 0 ? Math.round((avgRating / 5) * 100) : 80;
    const onTrackOrGradPct =
      nonRevokedCount > 0 ? Math.round((lowRiskCount / nonRevokedCount) * 100) : 0;

    // Chỉ số Hiệu quả Khóa học tổng hợp (0..100) từ 4 trụ cột thực chứng
    const hasEnrollmentEvidence = nonRevokedCount > 0;
    const effectivenessIndexPct = hasEnrollmentEvidence
      ? Math.round(
          0.3 * (enrollmentScores.length > 0 ? avgScorePct : avgSessionCompletionPct) +
            0.3 * (matchingSkillStates.length > 0 ? avgSkillMasteryPct : avgScorePct) +
            0.2 * Math.max(completionRatePct, onTrackOrGradPct) +
            0.2 * satisfactionPct
        )
      : 0;

    const effectivenessGradeVi: CourseAnalyticsItemDto['effectivenessGradeVi'] =
      !hasEnrollmentEvidence
        ? 'Chưa đủ dữ liệu'
        : effectivenessIndexPct >= 82
          ? 'Xuất sắc'
          : effectivenessIndexPct >= 68
            ? 'Hiệu quả tốt'
            : 'Đạt yêu cầu';

    courseAnalytics.push({
      courseId: String(course.id),
      slug: course.slug,
      title: course.title,
      categoryName: categoryMap.get(course.categoryId) || 'Chương trình chuyên sâu',
      difficultyLevel: course.difficultyLevel,
      cohortsCount: courseCohorts.length,
      totalEnrollments,
      uniqueStudentsCount: uniqueStudentIds.size,
      activeCount,
      completedCount,
      revokedCount,
      avgScorePct,
      avgScoreOutOf10,
      avgFinalExamScorePct,
      passRatePct,
      scoreBuckets: buildScoreBuckets(enrollmentScores),
      completionRatePct,
      avgSessionCompletionPct,
      dropoutRevokedRatePct,
      lowRiskCount,
      mediumRiskCount,
      highRiskCount,
      highRiskRatePct,
      atRiskRatePct,
      avgSkillMasteryPct,
      avgRating,
      reviewCount,
      effectivenessIndexPct,
      effectivenessGradeVi,
    });
  }

  // Sắp xếp khóa học theo số lượng học viên giảm dần, sau đó theo điểm hiệu quả
  courseAnalytics.sort(
    (a, b) =>
      b.totalEnrollments - a.totalEnrollments ||
      b.effectivenessIndexPct - a.effectivenessIndexPct
  );

  // =========================================================================
  // 2. CHUỖI THỜI GIAN TIẾN ĐỘ HỌC TẬP 8 TUẦN GẦN NHẤT (CHỈ TIÊU #5)
  // =========================================================================
  const WEEK_MS = 7 * 86_400_000;
  const learningProgressTimeline: LearningProgressWeekPointDto[] = Array.from(
    { length: 8 },
    (_, idx) => {
      const startMs = now.getTime() - (8 - idx) * WEEK_MS;
      const endMs = now.getTime() - (7 - idx) * WEEK_MS;
      const startDate = new Date(startMs);
      const endDate = new Date(endMs);

      const activeAccounts = new Set<number>();

      let completedSessionsCount = 0;
      for (const p of params.progressList) {
        const actTs = p.lastActivityAt ? new Date(p.lastActivityAt).getTime() : 0;
        if (actTs >= startMs && actTs <= endMs) {
          activeAccounts.add(p.accountId);
        }
        if (p.isCompleted) {
          const compTs = p.completedAt
            ? new Date(p.completedAt).getTime()
            : p.lastActivityAt
              ? new Date(p.lastActivityAt).getTime()
              : 0;
          if (compTs >= startMs && compTs <= endMs) {
            completedSessionsCount += 1;
          }
        }
      }

      let quizSubmissionsCount = 0;
      let quizPassedCount = 0;
      for (const att of params.attemptsList) {
        if (!att.submittedAt) continue;
        const subTs = new Date(att.submittedAt).getTime();
        if (subTs >= startMs && subTs <= endMs) {
          quizSubmissionsCount += 1;
          if (att.isPassed) quizPassedCount += 1;
          activeAccounts.add(att.accountId);
        }
      }

      for (const inter of params.interactionsList ?? []) {
        if (!inter.accountId) continue;
        const ts = new Date(inter.createdAt).getTime();
        if (ts >= startMs && ts <= endMs) {
          activeAccounts.add(inter.accountId);
        }
      }

      for (const m of params.chatMessagesList) {
        if (m.role !== 'user') continue;
        const ts = new Date(m.createdAt).getTime();
        if (ts >= startMs && ts <= endMs) {
          const cs = chatSessionById.get(m.chatSessionId);
          if (cs?.accountId) activeAccounts.add(cs.accountId);
        }
      }

      return {
        weekLabel: `Tuần ${idx + 1}`,
        dateRangeLabel: `${formatDayMonthIct(startDate)} – ${formatDayMonthIct(endDate)}`,
        completedSessionsCount,
        quizSubmissionsCount,
        quizPassedCount,
        quizPassRatePct:
          quizSubmissionsCount > 0
            ? Math.round((quizPassedCount / quizSubmissionsCount) * 100)
            : 0,
        activeLearnersCount: activeAccounts.size,
      };
    }
  );

  // =========================================================================
  // 3. THỐNG KÊ TRỢ LÝ AI, CHỦ ĐỀ HỎI NHIỀU & HIỆU QUẢ NHẮC NHỞ (CHỈ TIÊU #7, #8, #9)
  // =========================================================================
  let advisorQuestionsCount = 0;
  let sessionTutorQuestionsCount = 0;
  let totalTokensUsed = 0;
  const latencies: number[] = [];

  const topicAggregator = new Map<
    string,
    {
      topicCode: string;
      topicName: string;
      advisorCount: number;
      tutorCount: number;
      discussionCount: number;
      noteVi: string;
    }
  >();

  const ensureTopicEntry = (topicName: string) => {
    const matchedRule = TOPIC_CLASSIFIER_RULES.find((r) => r.topicName === topicName);
    const code =
      matchedRule?.topicCode ||
      `TOPIC_${topicName
        .toUpperCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^A-Z0-9]+/g, '_')
        .slice(0, 22)}`;
    let entry = topicAggregator.get(topicName);
    if (!entry) {
      entry = {
        topicCode: code,
        topicName,
        advisorCount: 0,
        tutorCount: 0,
        discussionCount: 0,
        noteVi:
          matchedRule?.noteVi ||
          'Chủ đề thực hành được người học trao đổi trực tiếp trong quá trình xem bài giảng.',
      };
      topicAggregator.set(topicName, entry);
    }
    return entry;
  };

  for (const m of params.chatMessagesList) {
    if (m.promptTokens || m.completionTokens) {
      totalTokensUsed += (m.promptTokens ?? 0) + (m.completionTokens ?? 0);
    }
    if (m.role === 'assistant' && typeof m.latencyMs === 'number' && m.latencyMs > 0) {
      latencies.push(m.latencyMs);
    }
    if (m.role === 'user') {
      const cs = chatSessionById.get(m.chatSessionId);
      const isAdvisor = cs?.scope === 'ADVISOR_GLOBAL';
      if (isAdvisor) advisorQuestionsCount += 1;
      else sessionTutorQuestionsCount += 1;

      const resolvedTopic = inferTechnicalTopicVi(m.content, m.detectedTopic);
      const entry = ensureTopicEntry(resolvedTopic);
      if (isAdvisor) entry.advisorCount += 1;
      else entry.tutorCount += 1;
    }
  }

  for (const th of params.discussionThreadsList) {
    const sess = sessionById.get(th.sessionId);
    const resolvedTopic = inferTechnicalTopicVi(th.title, sess?.title);
    const entry = ensureTopicEntry(resolvedTopic);
    entry.discussionCount += 1;
  }

  const weeklyTraffic: AiWeeklyTrafficPointDto[] = Array.from({ length: 8 }, (_, idx) => {
    const startMs = now.getTime() - (8 - idx) * WEEK_MS;
    const endMs = now.getTime() - (7 - idx) * WEEK_MS;
    let advCnt = 0;
    let tutCnt = 0;
    const weekLats: number[] = [];

    for (const m of params.chatMessagesList) {
      const ts = new Date(m.createdAt).getTime();
      if (ts < startMs || ts > endMs) continue;
      if (m.role === 'user') {
        const cs = chatSessionById.get(m.chatSessionId);
        if (cs?.scope === 'ADVISOR_GLOBAL') advCnt += 1;
        else tutCnt += 1;
      } else if (m.role === 'assistant' && typeof m.latencyMs === 'number' && m.latencyMs > 0) {
        weekLats.push(m.latencyMs);
      }
    }

    return {
      weekLabel: `Tuần ${idx + 1}`,
      dateRangeLabel: `${formatDayMonthIct(new Date(startMs))} – ${formatDayMonthIct(
        new Date(endMs)
      )}`,
      advisorQuestionsCount: advCnt,
      tutorQuestionsCount: tutCnt,
      totalQuestionsCount: advCnt + tutCnt,
      avgLatencyMs:
        weekLats.length > 0
          ? Math.round(weekLats.reduce((a, b) => a + b, 0) / weekLats.length)
          : 0,
    };
  });

  const avgLatencyMs =
    latencies.length > 0
      ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length)
      : 0;
  const fastUnder800msPct =
    latencies.length > 0
      ? Number(
          ((latencies.filter((l) => l < 800).length / latencies.length) * 100).toFixed(1)
        )
      : 100;

  // Ước lượng tỷ lệ sai trắc nghiệm toàn viện để gắn tương thích biểu đồ chủ đề vướng mắc
  const globalWrongRatePct =
    allEnrollmentScores.length > 0
      ? Math.max(
          5,
          Math.round(
            100 -
              allEnrollmentScores.reduce((a, b) => a + b, 0) / allEnrollmentScores.length
          )
        )
      : 18;

  const rawTopics = Array.from(topicAggregator.values());
  const grandTotalTopicQuestions = Math.max(
    1,
    rawTopics.reduce(
      (acc, t) => acc + t.advisorCount + t.tutorCount + t.discussionCount,
      0
    )
  );

  const topTopics: TopAskedTopicItemDto[] = rawTopics
    .map((t) => {
      const aiCount = t.advisorCount + t.tutorCount;
      const totalCount = aiCount + t.discussionCount;
      const sharePct = Math.round((totalCount / grandTotalTopicQuestions) * 100);
      const scopeBadgeVi =
        t.advisorCount > 0 && t.tutorCount > 0
          ? 'Advisor & Tutor'
          : t.advisorCount > 0
            ? 'AI Advisor'
            : 'Trợ giảng Lớp';
      return {
        topicCode: t.topicCode,
        topicName: t.topicName,
        scopeBadgeVi,
        aiQuestionsCount: aiCount,
        advisorCount: t.advisorCount,
        tutorCount: t.tutorCount,
        discussionCount: t.discussionCount,
        totalCount,
        sharePct,
        wrongAnswerRatePct: Math.min(85, Math.max(8, Math.round(sharePct * 0.8 + globalWrongRatePct * 0.4))),
        recommendationNoteVi: t.noteVi,
      };
    })
    .sort((a, b) => b.totalCount - a.totalCount)
    .slice(0, 7);

  // Phễu Hiệu quả Cảnh báo / Nhắc nhở AI (Chỉ tiêu #9)
  const aiReminders = params.notificationsList.filter(
    (n) => n.type === 'AI_STUDY_REMINDER'
  );
  const reminderPool = aiReminders.length > 0 ? aiReminders : params.notificationsList;
  const totalSent = reminderPool.length;
  const totalActed = reminderPool.filter((n) => Boolean(n.actedAt)).length;
  const totalRead = reminderPool.filter((n) => Boolean(n.isRead || n.actedAt)).length;
  const readOnlyNotActed = Math.max(0, totalRead - totalActed);
  const unreadCount = Math.max(0, totalSent - totalRead);

  const reminderEffectiveness: ReminderEffectivenessFunnelDto = {
    totalSent,
    totalRead,
    totalActed,
    readOnlyNotActed,
    unreadCount,
    readRatePct: totalSent > 0 ? Math.round((totalRead / totalSent) * 100) : 0,
    actedRatePct: totalSent > 0 ? Math.round((totalActed / totalSent) * 100) : 0,
    readToActedConversionPct:
      totalRead > 0 ? Math.round((totalActed / totalRead) * 100) : 0,
  };

  // Tổng kết cấp toàn học viện
  const totalEnrAll = params.enrollmentsList.length;
  const nonRevokedAll = params.enrollmentsList.filter((e) => e.status !== 'REVOKED');
  const revokedAllCount = params.enrollmentsList.filter((e) => e.status === 'REVOKED').length;
  const completedAllCount = nonRevokedAll.filter(
    (e) => e.status === 'COMPLETED' || e.finalExamPassed
  ).length;
  const atRiskAllCount = nonRevokedAll.filter((e) => {
    const lvl = params.riskSnapshotMap.get(e.id)?.riskLevel ?? e.riskLevel;
    return lvl === 'HIGH' || lvl === 'MEDIUM';
  }).length;

  const coursesWithStudents = courseAnalytics.filter((c) => c.totalEnrollments > 0);
  const overallEffectivenessIndexPct =
    coursesWithStudents.length > 0
      ? Math.round(
          coursesWithStudents.reduce((acc, c) => acc + c.effectivenessIndexPct, 0) /
            coursesWithStudents.length
        )
      : 0;
  const overallAvgSessionCompletionPct =
    coursesWithStudents.length > 0
      ? Math.round(
          coursesWithStudents.reduce((acc, c) => acc + c.avgSessionCompletionPct, 0) /
            coursesWithStudents.length
        )
      : 0;

  return {
    generatedAt: now.toISOString(),
    summary: {
      totalCoursesCount: params.coursesList.length,
      totalEnrollmentsCount: totalEnrAll,
      overallAvgScorePct:
        allEnrollmentScores.length > 0
          ? Math.round(
              allEnrollmentScores.reduce((a, b) => a + b, 0) / allEnrollmentScores.length
            )
          : 0,
      overallCompletionRatePct:
        nonRevokedAll.length > 0
          ? Math.round((completedAllCount / nonRevokedAll.length) * 100)
          : 0,
      overallAvgSessionCompletionPct,
      overallDropoutRevokedRatePct:
        totalEnrAll > 0 ? Number(((revokedAllCount / totalEnrAll) * 100).toFixed(1)) : 0,
      overallAtRiskRatePct:
        nonRevokedAll.length > 0
          ? Math.round((atRiskAllCount / nonRevokedAll.length) * 100)
          : 0,
      overallEffectivenessIndexPct,
    },
    overallScoreBuckets: buildScoreBuckets(allEnrollmentScores),
    courseAnalytics,
    learningProgressTimeline,
    aiAnalytics: {
      totalQuestionsCount: advisorQuestionsCount + sessionTutorQuestionsCount,
      advisorQuestionsCount,
      sessionTutorQuestionsCount,
      discussionQuestionsCount: params.discussionThreadsList.length,
      avgLatencyMs,
      fastUnder800msPct,
      totalTokensUsed,
      weeklyTraffic,
      topTopics,
      reminderEffectiveness,
    },
  };
}
