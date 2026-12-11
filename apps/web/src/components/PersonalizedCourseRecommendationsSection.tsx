import React, { useState } from 'react';
import {
  ArrowRight,
  Calendar,
  CheckCircle2,
  Compass,
  Loader2,
  Sparkles,
  Target,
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
    className: 'bg-brand/10 text-brand-hover dark:text-brand-bright border-brand/25',
  },
  2: {
    label: 'Nền tảng',
    className: 'bg-brand/10 text-brand-hover dark:text-brand-bright border-brand/25',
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
      className={`rounded-2xl bg-white dark:bg-surface-dark border border-brand/35 shadow-card p-5 sm:p-6 space-y-5 ${
        variant === 'CATALOG_HERO' ? 'mb-8' : ''
      }`}
    >
      {/* Header — mục tiêu nghề nghiệp đi kèm một liên kết chỉnh nhẹ ngay tại chỗ */}
      <div className="space-y-1.5">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-brand-hover dark:text-brand-bright">
          <Sparkles className="w-3.5 h-3.5 text-brand" />
          <span>Gợi ý từ AI</span>
        </span>

        <h2 className="text-lg sm:text-xl font-bold text-ink dark:text-ink-dark">
          {variant === 'CATALOG_HERO'
            ? 'Khóa học phù hợp nhất với bạn'
            : 'Khóa học tiếp theo nên học'}
        </h2>

        <p className="text-xs sm:text-sm text-muted dark:text-muted-dark max-w-3xl">
          {ctx?.hasCareerGoal ? (
            <>
              Theo mục tiêu:{' '}
              <strong className="text-ink dark:text-ink-dark">“{ctx.careerGoal}”</strong>{' '}
            </>
          ) : (
            <>Xếp theo mục tiêu &amp; kỹ năng còn thiếu của bạn. </>
          )}
          <button
            type="button"
            onClick={() => {
              setGoalDraft(ctx?.careerGoal || currentUser?.careerGoal || '');
              setIsEditingGoal((prev) => !prev);
            }}
            className="font-semibold text-brand-hover dark:text-brand-bright hover:underline cursor-pointer whitespace-nowrap"
          >
            {isEditingGoal ? 'Đóng' : ctx?.hasCareerGoal ? '· Đổi mục tiêu' : 'Đặt mục tiêu'}
          </button>
        </p>
      </div>

      {/* Hộp điều chỉnh nhanh mục tiêu nghề nghiệp để cập nhật gợi ý tức thì */}
      {isEditingGoal && (
        <form
          onSubmit={handleSaveQuickGoal}
          className="p-4 rounded-xl bg-canvas dark:bg-canvas-dark border border-brand/40 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold text-brand-hover dark:text-brand-bright flex items-center gap-1.5">
              <Target className="w-3.5 h-3.5" />
              <span>Chọn mẫu hoặc nhập mục tiêu để AI gợi ý lại:</span>
            </span>
            <div className="flex flex-wrap gap-1.5">
              {QUICK_GOAL_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => setGoalDraft(preset.goal)}
                  className="px-2.5 py-1 rounded-lg bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card hover:border-brand text-[11px] font-semibold cursor-pointer"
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
              className="flex-1 px-3.5 py-2 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card text-xs sm:text-sm"
            />
            <button
              type="submit"
              disabled={isSavingGoal || !goalDraft.trim()}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs font-bold cursor-pointer disabled:opacity-50 shrink-0"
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
              className="h-52 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark animate-pulse p-5"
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

            return (
              <article
                key={item.courseId}
                className={`rounded-xl p-5 flex flex-col justify-between gap-4 border transition-all ${
                  idx === 0
                    ? 'bg-gradient-to-b from-canvas to-white dark:from-canvas-elevated-dark dark:to-surface-dark border-brand/60'
                    : 'bg-canvas dark:bg-canvas-dark border-line dark:border-line-dark hover:border-brand/50'
                }`}
              >
                <div className="space-y-3">
                  {/* Hàng huy hiệu trên cùng */}
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {idx === 0 && (
                        <span className="px-2 py-0.5 rounded-md bg-brand text-white text-[11px] font-bold">
                          ★ Gợi ý hàng đầu
                        </span>
                      )}
                      <span
                        className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold ${diffBadge.className}`}
                      >
                        {diffBadge.label}
                      </span>
                    </div>

                    <span className="px-2.5 py-1 rounded-lg bg-brand text-white text-xs font-bold shrink-0 tabular-nums">
                      {item.matchScorePct}% phù hợp
                    </span>
                  </div>

                  <h3 className="text-sm sm:text-base font-bold text-ink dark:text-ink-dark leading-snug">
                    {item.title}
                  </h3>

                  {/* Hộp giải thích cá nhân hóa (Explainable AI) */}
                  <div className="p-3 rounded-lg bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card space-y-2">
                    <p className="text-xs text-prose dark:text-line-strong leading-relaxed line-clamp-2">
                      {item.explanationVi}
                    </p>

                    {item.targetSkillsToGain.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {item.targetSkillsToGain.slice(0, 3).map((sk) => (
                          <span
                            key={sk}
                            className="px-2 py-0.5 rounded bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark text-[10px] font-medium text-brand-hover dark:text-brand-bright"
                          >
                            + {sk}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                </div>

                {/* Chân thẻ: Đợt khai giảng đang mở & Nút hành động */}
                <div className="pt-3 border-t border-line dark:border-line-dark flex items-center justify-between gap-3">
                  {item.recommendedCohort ? (
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-[11px] text-muted dark:text-muted-dark truncate">
                        <Calendar className="w-3 h-3 shrink-0 text-brand" />
                        <span className="truncate">Khai giảng {item.recommendedCohort.startDate}</span>
                      </div>
                      <div className="text-sm font-bold text-ink dark:text-white tabular-nums">
                        {formatVnd(item.recommendedCohort.tuitionVnd)}
                      </div>
                    </div>
                  ) : (
                    <span className="text-[11px] text-muted dark:text-muted-dark flex items-center gap-1">
                      <Compass className="w-3.5 h-3.5 text-brand" />
                      <span>Xem chi tiết đề cương</span>
                    </span>
                  )}

                  <button
                    type="button"
                    onClick={() => handleOpenRecommendedCourse(item)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs font-bold cursor-pointer shrink-0"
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
