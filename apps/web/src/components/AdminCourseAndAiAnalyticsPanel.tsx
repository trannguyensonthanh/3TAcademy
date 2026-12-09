import React, { useState } from 'react';
import {
  AlertTriangle,
  Award,
  BarChart3,
  Bell,
  BookOpen,
  CheckCircle2,
  MessageSquare,
  Sparkles,
  Star,
  TrendingUp,
  Users,
} from 'lucide-react';
import {
  CourseRatingDistributionChart,
  DonutGaugeChart,
  HorizontalTopicBarChart,
  ScoreHistogramChart,
  SmoothAreaLineChart,
  StackedBarChart,
} from './charts';
import type { AcademyAnalyticsReportDto } from '../services/admin.api';

interface AdminCourseAndAiAnalyticsPanelProps {
  mode: 'COURSE_EFFECTIVENESS' | 'AI_REMINDER_ANALYTICS';
  report?: AcademyAnalyticsReportDto;
  ratingDistribution: Array<{
    stars: 1 | 2 | 3 | 4 | 5;
    count: number;
    percentage: number;
    highlightQuote: string;
  }>;
  avgCourseRating: number;
  totalReviewsCount: number;
  highRatingPct: number;
}

export const AdminCourseAndAiAnalyticsPanel: React.FC<AdminCourseAndAiAnalyticsPanelProps> = ({
  mode,
  report,
  ratingDistribution,
  avgCourseRating,
  totalReviewsCount,
  highRatingPct,
}) => {
  const [selectedScoreCourseId, setSelectedScoreCourseId] = useState<string>('ALL');

  if (!report) {
    return (
      <div className="bg-white dark:bg-[#111A15] rounded-2xl border border-[#E2ECE7] dark:border-[#1E2D24] p-8 text-center text-xs text-[#475569] dark:text-[#94A3B8]">
        Đang tổng hợp dữ liệu phân tích đào tạo &amp; trí tuệ nhân tạo từ cơ sở dữ liệu...
      </div>
    );
  }

  const coursesList = report.courseAnalytics ?? [];
  const selectedCourseForHist =
    selectedScoreCourseId === 'ALL'
      ? null
      : coursesList.find((c) => c.courseId === selectedScoreCourseId) ?? null;

  const activeScoreBuckets = selectedCourseForHist
    ? selectedCourseForHist.scoreBuckets
    : report.overallScoreBuckets;

  // =========================================================================
  // CHẾ ĐỘ 2: CHẤT LƯỢNG & HIỆU QUẢ KHÓA HỌC (MỤC 3.6 — CHỈ TIÊU #1..#6)
  // =========================================================================
  if (mode === 'COURSE_EFFECTIVENESS') {
    const courseStackedData = coursesList.map((c) => {
      const shortTitle =
        c.title.length > 26 ? `${c.title.split(':')[0]?.slice(0, 24) || c.title.slice(0, 24)}…` : c.title;
      return {
        label: shortTitle,
        subLabel: `${c.totalEnrollments} HV · ${c.cohortsCount} đợt`,
        subtitle: c.title,
        values: {
          completed: c.completedCount,
          onTrack: Math.max(0, c.lowRiskCount - c.completedCount),
          atRisk: c.mediumRiskCount + c.highRiskCount,
          revoked: c.revokedCount,
        },
      };
    });

    const timeline = report.learningProgressTimeline ?? [];
    const maxTimelineVal = Math.max(
      6,
      ...timeline.map((w) => Math.max(w.completedSessionsCount, w.quizSubmissionsCount))
    );
    const timelineChartData = timeline.map((w) => ({
      label: w.weekLabel,
      subLabel: w.dateRangeLabel,
      value: w.completedSessionsCount,
      secondaryValue: w.quizSubmissionsCount,
      detailText: `${w.completedSessionsCount} buổi hoàn thành · ${w.quizSubmissionsCount} lượt nộp Quiz (Đạt ${w.quizPassRatePct}%) · ${w.activeLearnersCount} HV hoạt động`,
    }));

    return (
      <div className="space-y-6">
        {/* 4 KPI Tổng hợp Học thuật */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white dark:bg-[#111A15] rounded-2xl border border-[#E2ECE7] dark:border-[#1E2D24] p-5 space-y-1">
            <div className="flex items-center justify-between text-xs text-[#475569] dark:text-[#94A3B8]">
              <span className="font-semibold">Điểm trung bình toàn khóa</span>
              <BarChart3 className="w-4 h-4 text-[#10B981]" />
            </div>
            <div className="text-2xl font-bold font-mono tabular-nums text-[#0F172A] dark:text-white">
              {(report.summary.overallAvgScorePct / 10).toFixed(1)} / 10
            </div>
            <p className="text-[11px] text-[#059669] dark:text-[#34D399] font-semibold">
              Trung bình {report.summary.overallAvgScorePct}% trên {coursesList.length} khóa học
            </p>
          </div>

          <div className="bg-white dark:bg-[#111A15] rounded-2xl border border-[#E2ECE7] dark:border-[#1E2D24] p-5 space-y-1">
            <div className="flex items-center justify-between text-xs text-[#475569] dark:text-[#94A3B8]">
              <span className="font-semibold">Tỷ lệ hoàn thành khóa học</span>
              <Award className="w-4 h-4 text-[#10B981]" />
            </div>
            <div className="text-2xl font-bold font-mono tabular-nums text-[#10B981]">
              {report.summary.overallCompletionRatePct}%
            </div>
            <p className="text-[11px] text-[#475569] dark:text-[#94A3B8]">
              Tiến độ hoàn thành buổi TB: <strong>{report.summary.overallAvgSessionCompletionPct}%</strong>
            </p>
          </div>

          <div className="bg-white dark:bg-[#111A15] rounded-2xl border border-[#E2ECE7] dark:border-[#1E2D24] p-5 space-y-1">
            <div className="flex items-center justify-between text-xs text-[#475569] dark:text-[#94A3B8]">
              <span className="font-semibold">Tỷ lệ bỏ học &amp; Nguy cơ sớm</span>
              <AlertTriangle className="w-4 h-4 text-amber-500" />
            </div>
            <div className="text-2xl font-bold font-mono tabular-nums text-[#0F172A] dark:text-white">
              {report.summary.overallDropoutRevokedRatePct}%{' '}
              <span className="text-xs font-normal text-[#475569] dark:text-[#94A3B8]">
                rút hồ sơ
              </span>
            </div>
            <p className="text-[11px] text-amber-600 dark:text-amber-400 font-semibold">
              Cảnh báo sớm AI V1 cần hỗ trợ: {report.summary.overallAtRiskRatePct}%
            </p>
          </div>

          <div className="bg-white dark:bg-[#111A15] rounded-2xl border border-[#E2ECE7] dark:border-[#1E2D24] p-5 space-y-1">
            <div className="flex items-center justify-between text-xs text-[#475569] dark:text-[#94A3B8]">
              <span className="font-semibold">Chỉ số Hiệu quả Đào tạo</span>
              <TrendingUp className="w-4 h-4 text-[#10B981]" />
            </div>
            <div className="text-2xl font-bold font-mono tabular-nums text-[#059669] dark:text-[#34D399]">
              {report.summary.overallEffectivenessIndexPct} / 100
            </div>
            <p className="text-[11px] text-[#475569] dark:text-[#94A3B8]">
              Tổng hợp Điểm · Kỹ năng Elo-IRT · Tốt nghiệp · Đánh giá
            </p>
          </div>
        </div>

        {/* Hàng 1: Số lượng HV / Tỷ lệ hoàn thành / Bỏ học theo Khóa học & Phổ điểm theo Khóa học */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
          {/* Biểu đồ A: Số lượng học viên, Hoàn thành & Nguy cơ bỏ học theo Khóa học (#2, #3, #4) */}
          <div className="bg-white dark:bg-[#111A15] rounded-2xl border border-[#E2ECE7] dark:border-[#1E2D24] p-6 flex flex-col justify-between space-y-4">
            <div className="space-y-1">
              <span className="text-xs font-mono font-bold text-[#059669] dark:text-[#34D399]">
                1. SỐ LƯỢNG HỌC VIÊN, HOÀN THÀNH &amp; BỎ HỌC THEO KHÓA HỌC
              </span>
              <h2 className="text-base sm:text-lg font-bold">
                Phân bổ quy mô học viên &amp; chất lượng giữ chân theo từng khóa học gốc
              </h2>
              <p className="text-xs text-[#475569] dark:text-[#94A3B8]">
                Gộp toàn bộ các đợt khai giảng của từng khóa học, tách bạch học viên đã tốt nghiệp, đang bám tiến độ, nguy cơ bỏ học (AI Early-Warning V1) và đã rút hồ sơ.
              </p>
            </div>

            <StackedBarChart
              data={courseStackedData}
              unit="HV"
              segments={[
                { key: 'completed', label: 'Đã hoàn thành', color: '#10B981' },
                { key: 'onTrack', label: 'Đang học đúng hạn', color: '#0EA5E9' },
                { key: 'atRisk', label: 'Nguy cơ chậm / bỏ học', color: '#F59E0B' },
                { key: 'revoked', label: 'Đã bỏ học / Rút hồ sơ', color: '#EF4444' },
              ]}
            />
          </div>

          {/* Biểu đồ B: Điểm số & Phổ điểm theo từng Khóa học (#1) */}
          <div className="bg-white dark:bg-[#111A15] rounded-2xl border border-[#E2ECE7] dark:border-[#1E2D24] p-6 flex flex-col justify-between space-y-4">
            <div className="space-y-3">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-mono font-bold text-[#059669] dark:text-[#34D399]">
                    2. PHỔ ĐIỂM SỐ THEO KHÓA HỌC
                  </span>
                  <span className="text-xs font-mono font-bold text-[#10B981]">
                    Điểm TB:{' '}
                    {selectedCourseForHist
                      ? `${selectedCourseForHist.avgScorePct}% (${selectedCourseForHist.passRatePct}% đạt >= 70)`
                      : `${report.summary.overallAvgScorePct}%`}
                  </span>
                </div>
                <h2 className="text-base sm:text-lg font-bold">
                  Phân phối kết quả học tập theo khóa học được chọn
                </h2>
              </div>

              {/* Bộ lọc chọn Khóa học */}
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setSelectedScoreCourseId('ALL')}
                  className={`px-3 py-1.5 rounded-lg text-[11px] font-bold transition-colors cursor-pointer ${
                    selectedScoreCourseId === 'ALL'
                      ? 'bg-[#10B981] text-white'
                      : 'bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] text-[#475569] dark:text-[#94A3B8]'
                  }`}
                >
                  Toàn học viện
                </button>
                {coursesList.map((cr) => {
                  const shortName = cr.title.split(':')[0]?.trim() || cr.title.slice(0, 22);
                  const active = selectedScoreCourseId === cr.courseId;
                  return (
                    <button
                      key={cr.courseId}
                      type="button"
                      onClick={() => setSelectedScoreCourseId(cr.courseId)}
                      className={`px-3 py-1.5 rounded-lg text-[11px] font-bold transition-colors cursor-pointer truncate max-w-[190px] ${
                        active
                          ? 'bg-[#10B981] text-white'
                          : 'bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] text-[#475569] dark:text-[#94A3B8]'
                      }`}
                      title={cr.title}
                    >
                      {shortName}
                    </button>
                  );
                })}
              </div>
            </div>

            <ScoreHistogramChart buckets={activeScoreBuckets} />
          </div>
        </div>

        {/* Hàng 2: Tiến độ học tập theo thời gian 8 tuần (#5) */}
        <div className="bg-white dark:bg-[#111A15] rounded-2xl border border-[#E2ECE7] dark:border-[#1E2D24] p-6 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <span className="text-xs font-mono font-bold text-[#059669] dark:text-[#34D399]">
                3. TIẾN ĐỘ HỌC TẬP THEO THỜI GIAN (8 TUẦN GẦN NHẤT)
              </span>
              <h2 className="text-base sm:text-lg font-bold">
                Nhịp độ hoàn thành buổi học &amp; lượt nộp bài kiểm tra qua từng tuần
              </h2>
              <p className="text-xs text-[#475569] dark:text-[#94A3B8]">
                Theo dõi xu hướng hoàn thành bài giảng và tần suất làm bài đánh giá năng lực trên toàn hệ thống theo chu kỳ tuần.
              </p>
            </div>
            <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] text-xs font-mono font-semibold text-[#059669] dark:text-[#34D399]">
              <span>
                Tổng 8 tuần:{' '}
                {timeline.reduce((s, w) => s + w.completedSessionsCount, 0)} buổi hoàn thành ·{' '}
                {timeline.reduce((s, w) => s + w.quizSubmissionsCount, 0)} lượt nộp Quiz
              </span>
            </div>
          </div>

          <SmoothAreaLineChart
            data={timelineChartData}
            minY={0}
            maxY={maxTimelineVal}
            unit=" buổi"
            secondaryUnit=" lượt nộp"
            primarySeriesLabel="Buổi học hoàn thành"
            secondarySeriesLabel="Lượt nộp bài kiểm tra"
          />
        </div>

        {/* Hàng 3: Bảng ma trận đối sánh Hiệu quả Khóa học toàn diện (#1, #2, #3, #4, #6) */}
        <div className="bg-white dark:bg-[#111A15] rounded-2xl border border-[#E2ECE7] dark:border-[#1E2D24] p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="text-xs font-mono font-bold text-[#059669] dark:text-[#34D399]">
                4. BẢNG ĐỐI SÁNH CHẤT LƯỢNG &amp; HIỆU QUẢ ĐÀO TẠO THEO KHÓA HỌC
              </span>
              <h2 className="text-base sm:text-lg font-bold mt-0.5">
                Tổng hợp Học viên, Điểm số, Tỷ lệ hoàn thành, Tỷ lệ bỏ học &amp; Chỉ số Hiệu quả
              </h2>
            </div>
            <span className="text-xs text-[#475569] dark:text-[#94A3B8]">
              Công thức Hiệu quả: 30% Điểm số + 30% Kỹ năng Elo-IRT + 20% Hoàn thành/Tiến độ + 20% Đánh giá
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#E2ECE7] dark:border-[#1E2D24] text-[#475569] dark:text-[#94A3B8]">
                  <th className="py-3 px-3 font-semibold">Khóa học &amp; Lĩnh vực</th>
                  <th className="py-3 px-3 font-semibold text-center">Số học viên</th>
                  <th className="py-3 px-3 font-semibold text-center">Điểm số TB</th>
                  <th className="py-3 px-3 font-semibold text-center">Tỷ lệ hoàn thành</th>
                  <th className="py-3 px-3 font-semibold text-center">Bỏ học / Nguy cơ</th>
                  <th className="py-3 px-3 font-semibold text-center">Kỹ năng &amp; Đánh giá</th>
                  <th className="py-3 px-3 font-semibold">Hiệu quả khóa học</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2ECE7] dark:divide-[#1E2D24]">
                {coursesList.map((cr) => (
                  <tr
                    key={cr.courseId}
                    className="hover:bg-[#F7FBF9]/70 dark:hover:bg-[#090F0C]/70 transition-colors"
                  >
                    <td className="py-3.5 px-3 max-w-[260px]">
                      <div className="font-bold text-[#0F172A] dark:text-[#ECFDF5] line-clamp-2">
                        {cr.title}
                      </div>
                      <div className="text-[11px] text-[#475569] dark:text-[#94A3B8] mt-0.5">
                        {cr.categoryName} · {cr.cohortsCount} đợt lớp
                      </div>
                    </td>

                    <td className="py-3.5 px-3 text-center font-mono">
                      <div className="font-bold text-[#0F172A] dark:text-white inline-flex items-center gap-1">
                        <Users className="w-3.5 h-3.5 text-[#10B981]" />
                        <span>{cr.totalEnrollments} HV</span>
                      </div>
                      <div className="text-[10px] text-[#475569] dark:text-[#94A3B8]">
                        {cr.activeCount} đang học · {cr.completedCount} tốt nghiệp
                      </div>
                    </td>

                    <td className="py-3.5 px-3 text-center font-mono">
                      <div className="font-bold text-[#059669] dark:text-[#34D399]">
                        {cr.avgScoreOutOf10.toFixed(1)} / 10 ({cr.avgScorePct}%)
                      </div>
                      <div className="text-[10px] text-[#475569] dark:text-[#94A3B8]">
                        {cr.passRatePct}% đạt chuẩn &ge; 70%
                      </div>
                    </td>

                    <td className="py-3.5 px-3 text-center font-mono">
                      <div className="font-bold text-[#10B981]">{cr.completionRatePct}%</div>
                      <div className="text-[10px] text-[#475569] dark:text-[#94A3B8]">
                        Tiến độ buổi TB: {cr.avgSessionCompletionPct}%
                      </div>
                    </td>

                    <td className="py-3.5 px-3 text-center font-mono">
                      <div className="font-bold text-[#EF4444]">
                        {cr.dropoutRevokedRatePct}% rút ({cr.revokedCount})
                      </div>
                      <div className="text-[10px] text-amber-600 dark:text-amber-400 font-semibold">
                        Nguy cơ V1: {cr.atRiskRatePct}% ({cr.highRiskCount} cao)
                      </div>
                    </td>

                    <td className="py-3.5 px-3 text-center font-mono">
                      <div className="font-semibold text-[#0F172A] dark:text-[#ECFDF5]">
                        Elo-IRT: {cr.avgSkillMasteryPct}/100
                      </div>
                      <div className="text-[10px] text-amber-600 dark:text-amber-400 inline-flex items-center gap-1">
                        <Star className="w-3 h-3 fill-amber-400 text-amber-400" />
                        <span>
                          {cr.reviewCount > 0
                            ? `${cr.avgRating}/5 (${cr.reviewCount})`
                            : 'Chưa có đánh giá'}
                        </span>
                      </div>
                    </td>

                    <td className="py-3.5 px-3 min-w-[170px]">
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono font-bold text-[#0F172A] dark:text-white">
                            {cr.effectivenessIndexPct}/100
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                              cr.effectivenessGradeVi === 'Xuất sắc'
                                ? 'bg-[#D1FAE5] dark:bg-emerald-950 text-[#065F46] dark:text-emerald-300'
                                : cr.effectivenessGradeVi === 'Hiệu quả tốt'
                                  ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                                  : 'bg-slate-200 dark:bg-slate-800 text-[#475569] dark:text-[#94A3B8]'
                            }`}
                          >
                            {cr.effectivenessGradeVi}
                          </span>
                        </div>
                        <div className="h-1.5 w-full rounded-full bg-[#E2ECE7] dark:bg-[#1E2D24] overflow-hidden">
                          <div
                            className="h-full rounded-full bg-[#10B981]"
                            style={{
                              width: `${Math.min(100, Math.max(4, cr.effectivenessIndexPct))}%`,
                            }}
                          />
                        </div>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // CHẾ ĐỘ 3: PHÂN TÍCH TRỢ LÝ AI & NHẮC HỌC (MỤC 3.6 — CHỈ TIÊU #7, #8, #9)
  // =========================================================================
  const ai = report.aiAnalytics;
  const funnel = ai.reminderEffectiveness;

  const weeklyAiStacked = ai.weeklyTraffic.map((w) => ({
    label: w.weekLabel,
    subLabel: w.dateRangeLabel,
    subtitle: `${w.weekLabel} (${w.dateRangeLabel}) · Độ trễ TB ${w.avgLatencyMs}ms`,
    values: {
      tutor: w.tutorQuestionsCount,
      advisor: w.advisorQuestionsCount,
    },
  }));

  const topicChartItems = ai.topTopics.map((t) => ({
    skillCode: t.topicCode,
    topicName: t.topicName,
    sessionLabel: `${t.scopeBadgeVi} · ${t.sharePct}%`,
    wrongAnswerRatePct: t.wrongAnswerRatePct,
    discussionQuestionsCount: t.discussionCount,
    aiTutorQueriesCount: t.aiQuestionsCount,
    recommendationNote: t.recommendationNoteVi,
  }));

  const reminderSegments = [
    {
      label: 'Đã quay lại học (actedAt)',
      value: funnel.totalActed,
      countText: `${funnel.totalActed}/${funnel.totalSent} lượt (${funnel.actedRatePct}%)`,
      color: '#10B981',
      description: 'Học viên mở lời nhắc hoặc tự quay lại xem video / nộp Quiz trong cửa sổ 48h.',
    },
    {
      label: 'Đã đọc thông báo',
      value: funnel.readOnlyNotActed,
      countText: `${funnel.readOnlyNotActed}/${funnel.totalSent} lượt`,
      color: '#0EA5E9',
      description: 'Đã mở xem lời nhắc trên web nhưng chưa hoàn tất hoạt động ôn tập.',
    },
    {
      label: 'Chưa mở thông báo',
      value: funnel.unreadCount,
      countText: `${funnel.unreadCount}/${funnel.totalSent} lượt`,
      color: '#F59E0B',
      description: 'Lời nhắc mới gửi hoặc học viên chưa đăng nhập lại.',
    },
  ];

  return (
    <div className="space-y-6">
      {/* 3 Thẻ KPI Trợ lý AI & Nhắc học */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-white dark:bg-[#111A15] rounded-2xl border border-[#E2ECE7] dark:border-[#1E2D24] p-5 space-y-1">
          <div className="flex items-center justify-between text-xs text-[#475569] dark:text-[#94A3B8]">
            <span className="font-mono font-bold text-[#059669] dark:text-[#34D399]">
              TỔNG CÂU HỎI GỬI TỚI AI
            </span>
            <MessageSquare className="w-4 h-4 text-[#10B981]" />
          </div>
          <div className="text-2xl font-bold font-mono tabular-nums">
            {ai.totalQuestionsCount} câu hỏi
          </div>
          <p className="text-xs text-[#475569] dark:text-[#94A3B8]">
            Trợ giảng lớp: <strong>{ai.sessionTutorQuestionsCount}</strong> · AI Advisor:{' '}
            <strong>{ai.advisorQuestionsCount}</strong> · Thảo luận Q&amp;A:{' '}
            <strong>{ai.discussionQuestionsCount}</strong>
          </p>
        </div>

        <div className="bg-white dark:bg-[#111A15] rounded-2xl border border-[#E2ECE7] dark:border-[#1E2D24] p-5 space-y-1">
          <div className="flex items-center justify-between text-xs text-[#475569] dark:text-[#94A3B8]">
            <span className="font-mono font-bold text-[#059669] dark:text-[#34D399]">
              TỐC ĐỘ PHẢN HỒI &amp; HIỆU NĂNG RAG
            </span>
            <Sparkles className="w-4 h-4 text-[#10B981]" />
          </div>
          <div className="text-2xl font-bold font-mono tabular-nums">
            {ai.avgLatencyMs} ms
          </div>
          <p className="text-xs text-[#475569] dark:text-[#94A3B8]">
            <strong>{ai.fastUnder800msPct}%</strong> phản hồi &lt; 800ms · Tổng{' '}
            <strong>{ai.totalTokensUsed.toLocaleString('vi-VN')}</strong> tokens
          </p>
        </div>

        <div className="bg-white dark:bg-[#111A15] rounded-2xl border border-[#E2ECE7] dark:border-[#1E2D24] p-5 space-y-1">
          <div className="flex items-center justify-between text-xs text-[#475569] dark:text-[#94A3B8]">
            <span className="font-mono font-bold text-[#059669] dark:text-[#34D399]">
              HIỆU QUẢ CẢNH BÁO / NHẮC NHỞ AI
            </span>
            <Bell className="w-4 h-4 text-[#10B981]" />
          </div>
          <div className="text-2xl font-bold font-mono tabular-nums text-[#10B981]">
            {funnel.actedRatePct}% ({funnel.totalActed}/{funnel.totalSent})
          </div>
          <p className="text-xs text-[#475569] dark:text-[#94A3B8]">
            Tỷ lệ mở đọc: <strong>{funnel.readRatePct}%</strong> · Chuyển đổi sau khi đọc:{' '}
            <strong>{funnel.readToActedConversionPct}%</strong>
          </p>
        </div>
      </div>

      {/* Hàng 1: Lưu lượng câu hỏi gửi tới AI theo tuần (#7) & Phễu hiệu quả nhắc nhở AI (#9) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
        <div className="bg-white dark:bg-[#111A15] rounded-2xl border border-[#E2ECE7] dark:border-[#1E2D24] p-6 flex flex-col justify-between space-y-4">
          <div className="space-y-1">
            <span className="text-xs font-mono font-bold text-[#059669] dark:text-[#34D399]">
              1. SỐ LƯỢNG CÂU HỎI GỬI TỚI AI THEO TUẦN (8 TUẦN)
            </span>
            <h2 className="text-base sm:text-lg font-bold">
              Phân tách lưu lượng Trợ giảng Bài học (Session Tutor) &amp; Cố vấn Khóa học (Advisor)
            </h2>
            <p className="text-xs text-[#475569] dark:text-[#94A3B8]">
              Đo lường nhu cầu hỏi đáp học thuật trong phòng video so với nhu cầu tư vấn chọn lộ trình khóa học công khai.
            </p>
          </div>

          <StackedBarChart
            data={weeklyAiStacked}
            unit="câu"
            segments={[
              { key: 'tutor', label: 'Trợ giảng Bài học (Session Tutor)', color: '#10B981' },
              { key: 'advisor', label: 'Cố vấn Lộ trình (AI Advisor)', color: '#0EA5E9' },
            ]}
          />
        </div>

        <div className="bg-white dark:bg-[#111A15] rounded-2xl border border-[#E2ECE7] dark:border-[#1E2D24] p-6 flex flex-col justify-between space-y-5">
          <div className="space-y-1">
            <span className="text-xs font-mono font-bold text-[#059669] dark:text-[#34D399]">
              2. HIỆU QUẢ CÁC CẢNH BÁO &amp; NHẮC NHỞ HỌC TẬP AI
            </span>
            <h2 className="text-base sm:text-lg font-bold">
              Phễu chuyển đổi 3 bước từ gửi cảnh báo đến hành động quay lại học tập
            </h2>
            <p className="text-xs text-[#475569] dark:text-[#94A3B8]">
              Ghi nhận tự động qua sự kiện nhấp chuông thông báo và cửa sổ quy đổi hành vi học tập 48 giờ (`notifications.acted_at`).
            </p>
          </div>

          <DonutGaugeChart
            segments={reminderSegments}
            centerLabel="Quay lại học"
            centerValue={`${funnel.actedRatePct}%`}
            centerSubtext={`${funnel.totalActed}/${funnel.totalSent} lời nhắc`}
          />

          <div className="grid grid-cols-3 gap-2.5 pt-3 border-t border-[#E2ECE7] dark:border-[#1E2D24] text-center text-xs">
            <div className="p-2.5 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24]">
              <div className="text-[11px] text-[#475569] dark:text-[#94A3B8]">1. Đã gửi nhắc</div>
              <div className="font-mono font-bold text-sm mt-0.5">{funnel.totalSent} lượt</div>
            </div>
            <div className="p-2.5 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24]">
              <div className="text-[11px] text-[#475569] dark:text-[#94A3B8]">2. Đã mở đọc</div>
              <div className="font-mono font-bold text-sm text-sky-600 dark:text-sky-400 mt-0.5">
                {funnel.totalRead} ({funnel.readRatePct}%)
              </div>
            </div>
            <div className="p-2.5 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24]">
              <div className="text-[11px] text-[#475569] dark:text-[#94A3B8]">3. Vào học lại</div>
              <div className="font-mono font-bold text-sm text-[#10B981] mt-0.5">
                {funnel.totalActed} ({funnel.actedRatePct}%)
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Hàng 2: Các chủ đề được hỏi nhiều nhất (#8) & Đánh giá sao khóa học */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
        <div className="bg-white dark:bg-[#111A15] rounded-2xl border border-[#E2ECE7] dark:border-[#1E2D24] p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="text-xs font-mono font-bold text-[#059669] dark:text-[#34D399]">
                3. BẢNG XẾP HẠNG CÁC CHỦ ĐỀ ĐƯỢC HỎI NHIỀU NHẤT
              </span>
              <h2 className="text-base sm:text-lg font-bold mt-0.5">
                Phân tích chủ đề kỹ thuật từ lịch sử hội thoại AI &amp; Thảo luận lớp học
              </h2>
            </div>
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#D1FAE5] dark:bg-emerald-950 text-[#065F46] dark:text-emerald-300 text-[11px] font-mono font-bold">
              <BookOpen className="w-3.5 h-3.5" />
              <span>{ai.topTopics.length} nhóm chủ đề</span>
            </span>
          </div>

          <HorizontalTopicBarChart items={topicChartItems} />
        </div>

        <div className="bg-white dark:bg-[#111A15] rounded-2xl border border-[#E2ECE7] dark:border-[#1E2D24] p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-mono font-bold text-[#059669] dark:text-[#34D399]">
                4. PHÂN BỔ ĐÁNH GIÁ HÀI LÒNG KHÓA HỌC (1 – 5 SAO)
              </div>
              <h2 className="text-base sm:text-lg font-bold mt-0.5">
                Phản hồi chất lượng giảng dạy &amp; trợ lý AI từ học viên thực tế
              </h2>
            </div>
            <span className="inline-flex items-center gap-1 text-xs font-mono font-bold text-[#059669] dark:text-[#34D399]">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>
                {totalReviewsCount > 0
                  ? `${highRatingPct}% đánh giá 4–5 sao`
                  : 'Chưa có đánh giá'}
              </span>
            </span>
          </div>

          <CourseRatingDistributionChart
            items={ratingDistribution}
            averageRating={avgCourseRating}
            totalReviews={totalReviewsCount}
          />
        </div>
      </div>
    </div>
  );
};
