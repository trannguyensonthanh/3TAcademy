import React, { useState } from 'react';
import {
  ArrowRight,
  Calendar,
  CheckCircle2,
  Compass,
  Edit3,
  Loader2,
  Sparkles,
  Target,
  TrendingUp,
} from 'lucide-react';
import { useAcademy } from '../context/AcademyContext';
import { formatVnd } from '../utils/academyLogic';
import {
  learningApi,
  PersonalizedCourseRecommendationItem,
  LearnerRecommendationContext,
} from '../services/learning.api';
import { profileAndInterviewApi } from '../services/profile-interview.api';
import { useAsyncData } from '../hooks/useAsyncData';

const DIFFICULTY_BADGES: Record<number, { label: string; className: string }> = {
  1: {
    label: 'Nhập môn',
    className: 'bg-emerald-500/10 text-[#059669] dark:text-[#34D399] border-emerald-500/25',
  },
  2: {
    label: 'Nền tảng',
    className: 'bg-emerald-500/10 text-[#059669] dark:text-[#34D399] border-emerald-500/25',
  },
  3: {
    label: 'Trung cấp',
    className: 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/25',
  },
  4: {
    label: 'Chuyên sâu',
    className: 'bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/25',
  },
  5: {
    label: 'Nâng cao',
    className: 'bg-purple-500/10 text-purple-700 dark:text-purple-300 border-purple-500/25',
  },
};

const QUICK_GOAL_PRESETS = [
  {
    label: 'Người mới / Trái ngành',
    goal: 'Mình trái ngành mới bắt đầu từ con số 0, muốn học nền tảng Python & SQL để theo ngành Dữ liệu và AI.',
  },
  {
    label: 'Kỹ sư AI & RAG',
    goal: 'Trở thành AI Engineer chuyên sâu Hybrid RAG, pgvector HNSW, LLM Agents và LLMOps thực chiến.',
  },
  {
    label: 'Kiến trúc Backend',
    goal: 'Trở thành Senior Backend Engineer thiết kế hệ thống phân tán chịu tải cao, PostgreSQL ACID & Redis.',
  },
  {
    label: 'Kỹ sư Dữ liệu Streaming',
    goal: 'Phát triển lên Data Engineer xây dựng Streaming Pipeline với Apache Kafka, PySpark và dbt Lakehouse.',
  },
];

interface PersonalizedCourseRecommendationsSectionProps {
  variant?: 'CATALOG_HERO' | 'DASHBOARD_SECTION';
  maxItems?: number;
}

export const PersonalizedCourseRecommendationsSection: React.FC<
  PersonalizedCourseRecommendationsSectionProps
> = ({ variant = 'CATALOG_HERO', maxItems = 3 }) => {
  const { role, currentUser, setCurrentUser, navigate } = useAcademy();
  const isStudentLoggedIn = role === 'STUDENT' && Boolean(currentUser?.id);

  const [refreshNonce, setRefreshNonce] = useState(0);
  const [isEditingGoal, setIsEditingGoal] = useState(false);
  const [goalDraft, setGoalDraft] = useState(currentUser?.careerGoal || '');
  const [isSavingGoal, setIsSavingGoal] = useState(false);
  const [expandedBreakdownId, setExpandedBreakdownId] = useState<string | null>(null);

  const { data, isLoading } = useAsyncData(
    async () => {
      if (!isStudentLoggedIn) return null;
      return learningApi.getPersonalizedCourseRecommendations(maxItems);
    },
    [isStudentLoggedIn, currentUser?.id, currentUser?.careerGoal, maxItems, refreshNonce]
  );

  if (!isStudentLoggedIn) {
    return null;
  }

  const recommendations: PersonalizedCourseRecommendationItem[] = data?.recommendations ?? [];
  const ctx: LearnerRecommendationContext | undefined = data?.learnerContext;

  if (!isLoading && recommendations.length === 0) {
    return null;
  }

  const handleSaveQuickGoal = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = goalDraft.trim();
    if (!cleaned) return;
    setIsSavingGoal(true);
    try {
      await profileAndInterviewApi.updateMyProfile({
        fullName: currentUser?.fullName || 'Học viên',
        bio: currentUser?.bio || '',
        careerGoal: cleaned,
        phone: currentUser?.phone,
        avatarUrl: currentUser?.avatarUrl,
        preferences: currentUser?.preferences,
      });
      setCurrentUser((prev) => (prev ? { ...prev, careerGoal: cleaned } : prev));
      setIsEditingGoal(false);
      setRefreshNonce((n) => n + 1);
    } finally {
      setIsSavingGoal(false);
    }
  };

  const handleOpenRecommendedCourse = (item: PersonalizedCourseRecommendationItem) => {
    void learningApi
      .trackLearnerInteraction({
        interactionType: 'RECOMMENDATION_CLICK',
        courseIdOrSlug: item.slug,
        metadata: {
          matchScorePct: item.matchScorePct,
          stage: item.recommendationStage,
          sourceVariant: variant,
        },
      })
      .catch(() => undefined);

    if (item.recommendedCohort?.code) {
      navigate(`/courses/${item.slug}?cohort=${encodeURIComponent(item.recommendedCohort.code)}`);
    } else {
      navigate(`/courses/${item.slug}`);
    }
  };

  return (
    <section
      aria-label="Khuyến nghị khóa học cá nhân hóa từ AI"
      className={`rounded-2xl bg-white dark:bg-[#111A15] border border-[#10B981]/35 shadow-2xs p-5 sm:p-6 space-y-5 ${
        variant === 'CATALOG_HERO' ? 'mb-8' : ''
      }`}
    >
      {/* Header + Tín hiệu cá nhân hóa + Nút chỉnh nhanh mục tiêu */}
      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#D1FAE5] dark:bg-emerald-950 text-[#065F46] dark:text-[#34D399] text-[11px] font-bold">
              <Sparkles className="w-3.5 h-3.5 text-[#10B981]" />
              <span>Gợi ý Lộ trình Cá nhân hóa bởi AI</span>
            </span>
            {ctx && (
              <span className="px-2.5 py-1 rounded-full bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] text-[11px] font-mono text-[#475569] dark:text-[#94A3B8]">
                {ctx.cvSkillsCount > 0 ? `${ctx.cvSkillsCount} kỹ năng CV · ` : ''}
                {ctx.completedCoursesCount > 0
                  ? `Đã tốt nghiệp ${ctx.completedCoursesCount} khóa · `
                  : ''}
                {ctx.trackedInteractionsCount} tín hiệu tương tác
              </span>
            )}
          </div>

          <h2 className="text-lg sm:text-xl font-bold text-[#0F172A] dark:text-[#ECFDF5]">
            {variant === 'CATALOG_HERO'
              ? 'Khóa học phù hợp nhất với năng lực & mục tiêu của riêng bạn'
              : 'Đề xuất Khóa học Tiếp theo trên Lộ trình của Bạn'}
          </h2>

          <p className="text-xs sm:text-sm text-[#475569] dark:text-[#94A3B8] max-w-3xl">
            {ctx?.hasCareerGoal ? (
              <>
                Đang tối ưu theo mục tiêu:{' '}
                <strong className="text-[#0F172A] dark:text-[#ECFDF5]">“{ctx.careerGoal}”</strong>
              </>
            ) : (
              'Hệ thống kết hợp Vector ngữ nghĩa mục tiêu, khoảng trống kỹ năng (Skill-Gap), điều kiện tiên quyết và lịch sử tra cứu để xếp hạng khóa học vừa sức nhất.'
            )}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              setGoalDraft(ctx?.careerGoal || currentUser?.careerGoal || '');
              setIsEditingGoal((prev) => !prev);
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] hover:border-[#10B981] text-xs font-bold text-[#0F172A] dark:text-[#ECFDF5] cursor-pointer"
          >
            <Edit3 className="w-3.5 h-3.5 text-[#10B981]" />
            <span>{isEditingGoal ? 'Đóng khung mục tiêu' : 'Điều chỉnh mục tiêu nghề nghiệp'}</span>
          </button>
        </div>
      </div>

      {/* Hộp điều chỉnh nhanh mục tiêu nghề nghiệp để cập nhật gợi ý tức thì */}
      {isEditingGoal && (
        <form
          onSubmit={handleSaveQuickGoal}
          className="p-4 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#10B981]/40 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold text-[#059669] dark:text-[#34D399] flex items-center gap-1.5">
              <Target className="w-3.5 h-3.5" />
              <span>Nhập mục tiêu nghề nghiệp hoặc chọn mẫu bên dưới để AI tính lại lộ trình ngay:</span>
            </span>
            <div className="flex flex-wrap gap-1.5">
              {QUICK_GOAL_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => setGoalDraft(preset.goal)}
                  className="px-2.5 py-1 rounded-lg bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] hover:border-[#10B981] text-[11px] font-semibold cursor-pointer"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-col sm:flex-row gap-2.5">
            <input
              type="text"
              value={goalDraft}
              onChange={(e) => setGoalDraft(e.target.value)}
              placeholder="Ví dụ: Em trái ngành muốn học từ gốc để trở thành Kỹ sư AI làm hệ thống RAG..."
              className="flex-1 px-3.5 py-2 rounded-xl bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] text-xs sm:text-sm"
            />
            <button
              type="submit"
              disabled={isSavingGoal || !goalDraft.trim()}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-[#10B981] hover:bg-[#059669] text-white text-xs font-bold cursor-pointer disabled:opacity-50 shrink-0"
            >
              {isSavingGoal ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <CheckCircle2 className="w-3.5 h-3.5" />
              )}
              <span>Cập nhật gợi ý AI</span>
            </button>
          </div>
        </form>
      )}

      {/* Trạng thái đang tải */}
      {isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {[1, 2, 3].slice(0, maxItems).map((idx) => (
            <div
              key={idx}
              className="h-52 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] animate-pulse p-5"
            />
          ))}
        </div>
      ) : (
        <div
          className={`grid grid-cols-1 ${
            recommendations.length === 1
              ? 'lg:grid-cols-1'
              : recommendations.length === 2
                ? 'lg:grid-cols-2'
                : 'lg:grid-cols-3'
          } gap-4 items-stretch`}
        >
          {recommendations.slice(0, maxItems).map((item, idx) => {
            const diffBadge = DIFFICULTY_BADGES[item.difficultyLevel] || DIFFICULTY_BADGES[3];
            const showBreakdown = expandedBreakdownId === item.courseId;

            return (
              <article
                key={item.courseId}
                className={`rounded-xl p-5 flex flex-col justify-between gap-4 border transition-all ${
                  idx === 0
                    ? 'bg-gradient-to-b from-[#F7FBF9] to-white dark:from-[#0D1A13] dark:to-[#111A15] border-[#10B981]/60'
                    : 'bg-[#F7FBF9] dark:bg-[#090F0C] border-[#E2ECE7] dark:border-[#1E2D24] hover:border-[#10B981]/50'
                }`}
              >
                <div className="space-y-3">
                  {/* Hàng huy hiệu trên cùng */}
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="px-2 py-0.5 rounded-md bg-[#D1FAE5] dark:bg-emerald-950 text-[#065F46] dark:text-[#34D399] text-[11px] font-bold">
                        {idx === 0 ? `★ Ưu tiên #1 · ${item.stageBadgeVi}` : item.stageBadgeVi}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold ${diffBadge.className}`}
                      >
                        {diffBadge.label}
                      </span>
                    </div>

                    <span className="px-2.5 py-1 rounded-lg bg-[#10B981] text-white font-mono text-xs font-bold shrink-0">
                      {item.matchScorePct}% phù hợp
                    </span>
                  </div>

                  {/* Tiêu đề & danh mục */}
                  <div className="space-y-1">
                    <div className="text-[11px] font-semibold text-[#059669] dark:text-[#34D399]">
                      {item.category}
                    </div>
                    <h3 className="text-sm sm:text-base font-bold text-[#0F172A] dark:text-[#ECFDF5] leading-snug">
                      {item.title}
                    </h3>
                  </div>

                  {/* Hộp giải thích cá nhân hóa (Explainable AI) */}
                  <div className="p-3 rounded-lg bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] space-y-2">
                    <p className="text-xs text-[#334155] dark:text-[#CBD5E1] leading-relaxed">
                      {item.explanationVi}
                    </p>

                    {item.targetSkillsToGain.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {item.targetSkillsToGain.slice(0, 3).map((sk) => (
                          <span
                            key={sk}
                            className="px-2 py-0.5 rounded bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] text-[10px] font-medium text-[#059669] dark:text-[#34D399]"
                          >
                            + {sk}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Nút bật/tắt chi tiết 4 thành phần điểm AI */}
                  <div>
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedBreakdownId(showBreakdown ? null : item.courseId)
                      }
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#475569] dark:text-[#94A3B8] hover:text-[#10B981] cursor-pointer"
                    >
                      <TrendingUp className="w-3 h-3 text-[#10B981]" />
                      <span>
                        {showBreakdown
                          ? 'Ẩn chi tiết 4 trọng số AI'
                          : 'Xem phân rã điểm AI (Ngữ nghĩa · Kỹ năng · Tiên quyết)'}
                      </span>
                    </button>

                    {showBreakdown && (
                      <div className="mt-2 p-2.5 rounded-lg bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] grid grid-cols-2 gap-2 text-[11px]">
                        <div>
                          <div className="flex justify-between text-[#475569] dark:text-[#94A3B8]">
                            <span>Khớp mục tiêu</span>
                            <span className="font-mono font-bold text-[#0F172A] dark:text-white">
                              {item.scoreBreakdown.semanticFitPct}%
                            </span>
                          </div>
                          <div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 mt-1 overflow-hidden">
                            <div
                              className="h-full bg-[#10B981]"
                              style={{ width: `${item.scoreBreakdown.semanticFitPct}%` }}
                            />
                          </div>
                        </div>

                        <div>
                          <div className="flex justify-between text-[#475569] dark:text-[#94A3B8]">
                            <span>Bù đắp kỹ năng</span>
                            <span className="font-mono font-bold text-[#0F172A] dark:text-white">
                              {item.scoreBreakdown.skillGapPct}%
                            </span>
                          </div>
                          <div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 mt-1 overflow-hidden">
                            <div
                              className="h-full bg-[#10B981]"
                              style={{ width: `${item.scoreBreakdown.skillGapPct}%` }}
                            />
                          </div>
                        </div>

                        <div>
                          <div className="flex justify-between text-[#475569] dark:text-[#94A3B8]">
                            <span>Độ vừa sức</span>
                            <span className="font-mono font-bold text-[#0F172A] dark:text-white">
                              {item.scoreBreakdown.prerequisiteFitPct}%
                            </span>
                          </div>
                          <div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 mt-1 overflow-hidden">
                            <div
                              className="h-full bg-sky-500"
                              style={{ width: `${item.scoreBreakdown.prerequisiteFitPct}%` }}
                            />
                          </div>
                        </div>

                        <div>
                          <div className="flex justify-between text-[#475569] dark:text-[#94A3B8]">
                            <span>Hành vi / Uy tín</span>
                            <span className="font-mono font-bold text-[#0F172A] dark:text-white">
                              {item.scoreBreakdown.behaviorAffinityPct}%
                            </span>
                          </div>
                          <div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 mt-1 overflow-hidden">
                            <div
                              className="h-full bg-amber-500"
                              style={{ width: `${item.scoreBreakdown.behaviorAffinityPct}%` }}
                            />
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* Chân thẻ: Đợt khai giảng đang mở & Nút hành động */}
                <div className="pt-3 border-t border-[#E2ECE7] dark:border-[#1E2D24] flex items-center justify-between gap-3">
                  {item.recommendedCohort ? (
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-[11px] font-mono font-bold text-[#059669] dark:text-[#34D399]">
                        <Calendar className="w-3 h-3 shrink-0" />
                        <span className="truncate">{item.recommendedCohort.code}</span>
                      </div>
                      <div className="text-[11px] text-[#475569] dark:text-[#94A3B8] truncate">
                        KG: {item.recommendedCohort.startDate} ·{' '}
                        <strong className="text-[#0F172A] dark:text-white font-mono">
                          {formatVnd(item.recommendedCohort.tuitionVnd)}
                        </strong>
                      </div>
                    </div>
                  ) : (
                    <span className="text-[11px] text-[#475569] dark:text-[#94A3B8] flex items-center gap-1">
                      <Compass className="w-3.5 h-3.5 text-[#10B981]" />
                      <span>Xem chi tiết đề cương</span>
                    </span>
                  )}

                  <button
                    type="button"
                    onClick={() => handleOpenRecommendedCourse(item)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#10B981] hover:bg-[#059669] text-white text-xs font-bold cursor-pointer shrink-0"
                  >
                    <span>Xem lộ trình</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
};
