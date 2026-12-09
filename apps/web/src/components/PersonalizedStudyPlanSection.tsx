import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Clock,
  Compass,
  FileText,
  Play,
  RotateCcw,
  Sparkles,
  Target,
} from 'lucide-react';
import { useAcademy } from '../context/AcademyContext';
import {
  learningApi,
  type PersonalizedStudyActivityItem,
  type PersonalizedStudyPlanResponse,
} from '../services/learning.api';

interface PersonalizedStudyPlanSectionProps {
  variant: 'TODAY_SECTION' | 'SKILL_MAP_CARD';
  fallbackCohortId?: string;
}

export const PersonalizedStudyPlanSection: React.FC<PersonalizedStudyPlanSectionProps> = ({
  variant,
  fallbackCohortId,
}) => {
  const { role, currentUser, enrolledCohortIds, navigate } = useAcademy();
  const [plan, setPlan] = useState<PersonalizedStudyPlanResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(false);

  useEffect(() => {
    if (role !== 'STUDENT' || !currentUser?.id) {
      setPlan(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    learningApi
      .getPersonalizedStudyRecommendations()
      .then((res) => {
        if (!cancelled) {
          setPlan(res);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPlan(null);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [role, currentUser?.id, enrolledCohortIds.length]);

  const handleActionClick = (act: PersonalizedStudyActivityItem, url: string) => {
    void learningApi
      .trackLearnerInteraction({
        interactionType: 'RECOMMENDATION_CLICK',
        cohortId: Number(act.cohortId) || undefined,
        sessionId: act.sessionId ? Number(act.sessionId) || undefined : undefined,
        weight: 1.8,
        metadata: {
          recommendationKind: act.type,
          targetUrl: url,
        },
      })
      .catch(() => undefined);
    navigate(url);
  };

  const activities = plan?.activities ?? [];
  const remedialItems = activities.filter((a) => a.type === 'REMEDIAL_REVIEW');
  const primaryActivity = remedialItems[0] ?? activities[0];

  // =========================================================================
  // VARIANT 1: SKILL_MAP_CARD (Hiển thị trong cột lg:col-span-5 tại /app/progress)
  // =========================================================================
  if (variant === 'SKILL_MAP_CARD') {
    return (
      <div className="lg:col-span-5 rounded-2xl bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] p-6 flex flex-col justify-between space-y-4">
        <div className="space-y-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="inline-flex items-center gap-1.5 text-xs font-mono font-bold text-[#059669] dark:text-[#34D399]">
              <Sparkles className="w-3.5 h-3.5" />
              <span>CHẨN ĐOÁN &amp; ĐỀ XUẤT ÔN TẬP AI</span>
            </div>
            {plan && plan.summary.remedialCount > 0 && (
              <span className="px-2.5 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[11px] font-bold">
                {plan.summary.remedialCount} nội dung cần củng cố
              </span>
            )}
          </div>

          {loading && !plan ? (
            <div className="py-10 text-center text-xs text-[#475569] dark:text-[#94A3B8]">
              Đang phân tích kết quả bài kiểm tra &amp; mốc video cần ôn tập...
            </div>
          ) : !primaryActivity ? (
            <div className="py-8 px-4 rounded-xl bg-[#F8FAFC] dark:bg-[#090F0C] border border-dashed border-[#CBD5E1] dark:border-[#1E2D24] text-center space-y-2.5">
              <div className="text-sm font-bold text-[#0F172A] dark:text-[#ECFDF5]">
                Lộ trình kỹ năng đang ở trạng thái tốt
              </div>
              <p className="text-xs text-[#475569] dark:text-[#94A3B8] leading-relaxed">
                Hệ thống tự động đối chiếu từng câu trả lời sai trong Quiz với mốc giây video bài giảng và trang Slide PDF để chỉ điểm ôn tập chính xác cho bạn.
              </p>
              <div className="pt-1">
                <button
                  type="button"
                  onClick={() =>
                    navigate(fallbackCohortId ? `/app/cohorts/${fallbackCohortId}` : '/courses')
                  }
                  className="px-4 py-2 rounded-xl bg-[#F7FBF9] dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] hover:border-[#10B981] text-xs font-semibold text-[#0F172A] dark:text-[#ECFDF5] cursor-pointer"
                >
                  {fallbackCohortId ? 'Mở không gian lớp học →' : 'Khám phá khóa học →'}
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                      primaryActivity.type === 'REMEDIAL_REVIEW'
                        ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                        : 'bg-[#D1FAE5] dark:bg-emerald-950 text-[#065F46] dark:text-emerald-300'
                    }`}
                  >
                    {primaryActivity.urgencyBadgeVi}
                  </span>
                  <span className="text-[11px] font-mono font-semibold text-[#475569] dark:text-[#94A3B8]">
                    {primaryActivity.cohortCode} · ~{primaryActivity.estimatedMinutes} phút
                  </span>
                </div>
                <h3 className="text-base sm:text-lg font-bold text-[#0F172A] dark:text-[#ECFDF5] leading-snug">
                  {primaryActivity.headlineVi}
                </h3>
              </div>

              <p className="text-xs text-[#475569] dark:text-[#94A3B8] leading-relaxed">
                {primaryActivity.reasonVi}
              </p>

              {/* Khối thẻ mốc video + slide + chỉ số kỹ năng */}
              <div className="p-3.5 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] space-y-2.5 text-xs">
                {primaryActivity.skillName && typeof primaryActivity.currentSkillScore === 'number' && (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-semibold text-[#0F172A] dark:text-[#ECFDF5]">
                        Kỹ năng: {primaryActivity.skillName}
                      </span>
                      <span className="font-mono font-bold text-[#059669] dark:text-[#34D399]">
                        {primaryActivity.currentSkillScore}/100 → mục tiêu {primaryActivity.targetSkillScore ?? 70}+
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-[#E2ECE7] dark:bg-[#1E2D24] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[#10B981] transition-all"
                        style={{
                          width: `${Math.min(100, Math.max(8, primaryActivity.currentSkillScore))}%`,
                        }}
                      />
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  {primaryActivity.reviewTimestampLabel && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-[#111A15] border border-[#10B981]/40 font-mono text-[11px] font-bold text-[#059669] dark:text-[#34D399]">
                      <Clock className="w-3 h-3" />
                      <span>Video [{primaryActivity.reviewTimestampLabel}]</span>
                    </span>
                  )}
                  {primaryActivity.slideLabel && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] text-[11px] font-medium text-[#334155] dark:text-[#CBD5E1]">
                      <FileText className="w-3 h-3 text-[#10B981]" />
                      <span>{primaryActivity.slideLabel}</span>
                    </span>
                  )}
                </div>

                {primaryActivity.missedPromptPreview && (
                  <div className="text-[11px] text-[#475569] dark:text-[#94A3B8] italic line-clamp-2 pt-0.5">
                    Câu hỏi liên quan: &ldquo;{primaryActivity.missedPromptPreview}&rdquo;
                  </div>
                )}
              </div>

              {/* Nếu có nhiều hơn 1 hoạt động cần ôn, hiển thị gọn mục kế tiếp */}
              {activities.length > 1 && (
                <div className="space-y-1.5 pt-1">
                  <div className="text-[11px] font-semibold text-[#475569] dark:text-[#94A3B8]">
                    Hoạt động ưu tiên kế tiếp ({activities.length - 1}):
                  </div>
                  {activities.slice(1, 3).map((sub) => (
                    <button
                      key={sub.id}
                      type="button"
                      onClick={() => handleActionClick(sub, sub.primaryActionUrl)}
                      className="w-full text-left px-3 py-2 rounded-lg bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] hover:border-[#10B981] flex items-center justify-between gap-2 text-xs transition-colors cursor-pointer"
                    >
                      <span className="font-semibold text-[#0F172A] dark:text-[#ECFDF5] truncate">
                        {sub.headlineVi}
                      </span>
                      <span className="font-mono text-[11px] text-[#059669] dark:text-[#34D399] shrink-0">
                        {sub.reviewTimestampLabel ? `[${sub.reviewTimestampLabel}] →` : 'Mở →'}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </div>

        {primaryActivity && (
          <div className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-[#E2ECE7] dark:border-[#1E2D24]">
            <button
              type="button"
              onClick={() => handleActionClick(primaryActivity, primaryActivity.primaryActionUrl)}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#10B981] hover:bg-[#059669] text-white text-xs font-bold cursor-pointer transition-colors"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>{primaryActivity.primaryActionLabelVi}</span>
            </button>
            {primaryActivity.secondaryActionUrl && primaryActivity.secondaryActionLabelVi && (
              <button
                type="button"
                onClick={() =>
                  handleActionClick(primaryActivity, primaryActivity.secondaryActionUrl!)
                }
                className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] hover:border-[#10B981] text-xs font-semibold text-[#0F172A] dark:text-[#ECFDF5] cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5 text-[#10B981]" />
                <span>{primaryActivity.secondaryActionLabelVi}</span>
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  // =========================================================================
  // VARIANT 2: TODAY_SECTION (Hiển thị trên Bảng điều khiển Hôm nay /app)
  // =========================================================================
  if (enrolledCohortIds.length === 0 || (!loading && activities.length === 0)) {
    return null;
  }

  return (
    <section
      aria-label="Đề xuất ôn tập và hoạt động học tập cá nhân hóa"
      className="rounded-2xl bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] p-6 space-y-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="inline-flex items-center gap-1.5 text-xs font-mono font-bold text-[#059669] dark:text-[#34D399]">
            <Target className="w-3.5 h-3.5" />
            <span>LỘ TRÌNH ÔN TẬP &amp; HOẠT ĐỘNG CÁ NHÂN HÓA HÔM NAY</span>
          </div>
          <h2 className="text-base sm:text-lg font-bold text-[#0F172A] dark:text-[#ECFDF5]">
            {plan && plan.summary.remedialCount > 0
              ? `Phát hiện ${plan.summary.remedialCount} phần kiến thức cần xem lại để vượt chuẩn mở khóa`
              : 'Các bước học tập tiếp theo được tối ưu riêng cho tiến độ của bạn'}
          </h2>
          <p className="text-xs text-[#475569] dark:text-[#94A3B8]">
            Tổng hợp tự động từ lịch sử câu trả lời trắc nghiệm, mức độ thành thạo kỹ năng (Elo-IRT) và mốc thời gian xem video bài giảng.
          </p>
        </div>

        {plan && (
          <div className="flex flex-wrap items-center gap-2">
            {plan.summary.remedialCount > 0 && (
              <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 text-xs font-bold">
                <AlertTriangle className="w-3.5 h-3.5" />
                <span>{plan.summary.remedialCount} bài cần ôn lại</span>
              </span>
            )}
            {plan.summary.highestRiskLevel !== 'LOW' && (
              <span
                className={`px-3 py-1 rounded-full text-xs font-bold ${
                  plan.summary.highestRiskLevel === 'HIGH'
                    ? 'bg-rose-500/15 text-rose-600 dark:text-rose-300'
                    : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                }`}
              >
                {plan.summary.highestRiskLevel === 'HIGH'
                  ? 'Đang chậm nhịp độ lớp — ưu tiên hoàn thành'
                  : 'Cần giữ nhịp ôn tập tuần này'}
              </span>
            )}
          </div>
        )}
      </div>

      {loading && !plan ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {[1, 2].map((k) => (
            <div
              key={k}
              className="h-36 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] animate-pulse"
            />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {activities.slice(0, 4).map((act) => {
            const isRemedial = act.type === 'REMEDIAL_REVIEW';
            const isResume = act.type === 'RESUME_VIDEO';
            return (
              <div
                key={act.id}
                className={`p-4 rounded-xl border transition-colors flex flex-col justify-between space-y-3.5 ${
                  isRemedial
                    ? 'bg-amber-50/40 dark:bg-amber-950/15 border-amber-500/35 hover:border-amber-500/70'
                    : 'bg-[#F7FBF9] dark:bg-[#090F0C] border-[#E2ECE7] dark:border-[#1E2D24] hover:border-[#10B981]'
                }`}
              >
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span
                      className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md font-bold text-[11px] ${
                        isRemedial
                          ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                          : isResume
                            ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                            : 'bg-[#D1FAE5] dark:bg-emerald-950 text-[#065F46] dark:text-emerald-300'
                      }`}
                    >
                      {isRemedial ? (
                        <RotateCcw className="w-3 h-3" />
                      ) : isResume ? (
                        <Play className="w-3 h-3" />
                      ) : (
                        <Compass className="w-3 h-3" />
                      )}
                      <span>{act.urgencyBadgeVi}</span>
                    </span>
                    <span className="font-mono text-[11px] font-semibold text-[#475569] dark:text-[#94A3B8]">
                      {act.cohortCode} · ~{act.estimatedMinutes} phút
                    </span>
                  </div>

                  <h3 className="text-sm font-bold text-[#0F172A] dark:text-[#ECFDF5] leading-snug">
                    {act.headlineVi}
                  </h3>

                  <p className="text-xs text-[#475569] dark:text-[#94A3B8] leading-relaxed">
                    {act.reasonVi}
                  </p>

                  {/* Nhãn đoạn Video & Slide minh chứng */}
                  {(act.reviewTimestampLabel || act.slideLabel || act.skillName) && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                      {act.reviewTimestampLabel && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white dark:bg-[#111A15] border border-[#10B981]/40 font-mono text-[11px] font-bold text-[#059669] dark:text-[#34D399]">
                          <Clock className="w-3 h-3" />
                          <span>[{act.reviewTimestampLabel}]</span>
                        </span>
                      )}
                      {act.slideLabel && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] text-[11px] text-[#334155] dark:text-[#CBD5E1]">
                          <BookOpen className="w-3 h-3 text-[#10B981]" />
                          <span>{act.slideLabel}</span>
                        </span>
                      )}
                      {act.skillName && typeof act.currentSkillScore === 'number' && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] font-mono text-[11px] text-[#475569] dark:text-[#94A3B8]">
                          <span>
                            {act.skillName}: <strong>{act.currentSkillScore}</strong>/100
                          </span>
                        </span>
                      )}
                    </div>
                  )}
                </div>

                <div className="pt-2.5 border-t border-[#E2ECE7]/80 dark:border-[#1E2D24] flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => handleActionClick(act, act.primaryActionUrl)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#10B981] hover:bg-[#059669] text-white text-xs font-bold cursor-pointer transition-colors"
                  >
                    <span>{act.primaryActionLabelVi}</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>

                  {act.secondaryActionUrl && act.secondaryActionLabelVi && (
                    <button
                      type="button"
                      onClick={() => handleActionClick(act, act.secondaryActionUrl!)}
                      className="px-3 py-2 rounded-xl bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] hover:border-[#10B981] text-xs font-semibold text-[#0F172A] dark:text-[#ECFDF5] cursor-pointer"
                    >
                      {act.secondaryActionLabelVi}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};
