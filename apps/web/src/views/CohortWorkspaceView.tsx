import React, { useState } from 'react';
import {
  Play,
  Lock,
  CheckCircle2,
  FileText,
  Download,
  Award,
  Calendar,
  Clock,
  ArrowLeft,
  ShieldCheck,
  Video,
  Sparkles,
} from 'lucide-react';
import { useAcademy } from '../context/AcademyContext';
import {
  formatTimestamp,
  formatScheduleSlots,
  getDayOfWeekLabel,
  formatCleanSummaryText,
} from '../utils/academyLogic';
import {
  CompetencyVerifiedShield,
  AvatarWithFallback,
} from '../components/BotanicalStickers';
import { GraduationCertificateDiploma } from '../components/GraduationCertificateDiploma';
import { getAcademicClassification } from '../utils/certificatePdfExport';
import { studentLearningApi } from '../services/learning.api';
import { assessmentApi } from '../services/assessment.api';
import { useAsyncData, useAsyncQuery } from '../hooks/useAsyncData';

export const CohortWorkspaceView: React.FC<{ cohortId: string }> = ({ cohortId }) => {
  const {
    cohorts,
    courses,
    sessions,
    materials,
    certificates,
    enrolledCohortIds,
    role,
    currentUser,
    setStudentSidebarTab,
    navigate,
  } = useAcademy();

  const matchedCohort = cohorts.find(
    (c) => String(c.id) === String(cohortId) || c.code.toLowerCase() === cohortId.toLowerCase()
  );
  const fallbackCohort = matchedCohort ?? {
    id: cohortId,
    courseId: '',
    instructorId: '',
    code: cohortId,
    name: '',
    curriculumVersion: '',
    tuitionVnd: 0,
    enrolledCount: 0,
    maxSeats: 0,
    seatsRemaining: 0,
    enrollmentOpenAt: '',
    startDate: '',
    endDate: '',
    scheduleSlots: [],
    status: 'DRAFT' as const,
    staff: [],
  };
  const fallbackCourse =
    (fallbackCohort.courseId
      ? courses.find((cr) => String(cr.id) === String(fallbackCohort.courseId))
      : undefined) ?? {
      id: fallbackCohort.courseId,
      slug: '',
      title: 'Đang tải khóa học...',
      shortDescription: '',
      descriptionMd: '',
      category: 'AI & Dữ liệu' as const,
      categoryId: undefined,
      difficultyLevel: 1 as const,
      durationWeeks: 0,
      startingPriceVnd: 0,
      ratingAvg: 0,
      rating: 0,
      reviewCount: 0,
      skills: [],
      syllabusTemplate: [],
    };

  const {
    data: workspaceData,
    isLoading: isWorkspaceLoading,
    hasSettled: hasWorkspaceSettled,
    error: workspaceError,
    errorStatus: workspaceErrorStatus,
    errorCode: workspaceErrorCode,
    refetch: refetchWorkspace,
  } = useAsyncQuery(
    () => studentLearningApi.getCohortWorkspace(cohortId),
    {
      cohort: fallbackCohort,
      course: fallbackCourse,
      sessions: [],
      materials: [],
      finalExamPassed: false,
      isPlaceholder: true,
    } as {
      cohort: typeof fallbackCohort;
      course: typeof fallbackCourse;
      sessions: typeof sessions;
      materials: typeof materials;
      finalExamId?: string;
      finalExamPassed?: boolean;
      eligibleForFinalExam?: boolean;
      accessDenied?: boolean;
      isPlaceholder?: boolean;
    },
    [cohortId, role, currentUser?.id]
  );

  const cohort = workspaceData.cohort ?? fallbackCohort;
  const course = workspaceData.course ?? fallbackCourse;
  const resolvedFinalExamId =
    workspaceData.finalExamId || `final-exam-${cohort.id}`;

  const { data: finalExamResult } = useAsyncData(
    () =>
      !workspaceData.isPlaceholder && workspaceData.finalExamId
        ? assessmentApi.getAssessmentResult(workspaceData.finalExamId)
        : Promise.resolve(null),
    [workspaceData.isPlaceholder, workspaceData.finalExamId]
  );

  const workspaceSessions =
    workspaceData.sessions && workspaceData.sessions.length > 0
      ? workspaceData.sessions
      : [];
  const workspaceMaterials =
    workspaceData.materials && workspaceData.materials.length > 0
      ? workspaceData.materials
      : [];

  const [activeTab, setActiveTab] = useState<'SYLLABUS' | 'MATERIALS' | 'CERTIFICATE'>(
    'SYLLABUS'
  );
  const [downloadToast, setDownloadToast] = useState<string | null>(null);
  const [reviewRating, setReviewRating] = useState<number>(5);
  const [reviewComment, setReviewComment] = useState<string>('');
  const [isSubmittingReview, setIsSubmittingReview] = useState<boolean>(false);
  const [reviewFeedbackMsg, setReviewFeedbackMsg] = useState<string | null>(null);

  const completedCount = workspaceSessions.filter((s) => s.isCompleted).length;
  const primaryCert = Object.values(certificates).find(
    (c) => c.cohortCode === cohort.code && !c.isRevoked
  );
  const canTakeFinalExam =
    Boolean(workspaceData.eligibleForFinalExam) ||
    (workspaceSessions.length > 0 && completedCount === workspaceSessions.length);
  const isFinalExamLocked = Boolean(
    workspaceData.finalExamPassed || finalExamResult?.hasPassedFinalExam
  );
  const hasCohortInContext = enrolledCohortIds.some(
    (id) => String(id) === String(cohort.id) || String(id) === String(cohortId)
  );
  const isPendingInitialLoad =
    isWorkspaceLoading || (!hasWorkspaceSettled && Boolean(workspaceData.isPlaceholder));
  const isExplicitNotEnrolled =
    Boolean(workspaceData.accessDenied) ||
    workspaceErrorCode === 'NOT_ENROLLED_IN_COHORT' ||
    workspaceErrorStatus === 403;
  const hasNonEnrollmentError =
    Boolean(workspaceError) && !isExplicitNotEnrolled && Boolean(workspaceData.isPlaceholder);

  if (isPendingInitialLoad) {
    return (
      <div className="max-w-2xl mx-auto px-6 py-20 text-center space-y-3">
        <div className="w-8 h-8 rounded-full border-2 border-[#10B981] border-t-transparent animate-spin mx-auto" />
        <p className="text-sm font-semibold text-[#0F172A] dark:text-[#ECFDF5]">
          Đang tải không gian lớp học {cohort.code || ''}...
        </p>
      </div>
    );
  }

  if (hasNonEnrollmentError) {
    return (
      <div className="max-w-2xl mx-auto px-6 py-16 text-center space-y-5">
        <div className="space-y-2">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-amber-500/10 text-amber-700 dark:text-amber-300 font-mono text-xs font-bold">
            KHÔNG THỂ TẢI DỮ LIỆU LỚP HỌC
          </div>
          <h1 className="text-xl sm:text-2xl font-bold text-[#0F172A] dark:text-[#ECFDF5]">
            Kết nối tới Không gian Lớp học {cohort.code || cohortId} tạm thời gián đoạn
          </h1>
          <p className="text-xs sm:text-sm text-[#475569] dark:text-[#94A3B8] leading-relaxed">
            {workspaceError}
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
          <button
            type="button"
            onClick={() => void refetchWorkspace()}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#10B981] hover:bg-[#059669] text-white text-xs sm:text-sm font-semibold transition-colors cursor-pointer shadow-xs"
          >
            <span>Thử tải lại lớp học</span>
          </button>
          <button
            type="button"
            onClick={() => navigate('/app')}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] text-xs sm:text-sm font-semibold text-[#0F172A] dark:text-[#ECFDF5] cursor-pointer"
          >
            <span>Quay lại Góc học tập</span>
          </button>
        </div>
      </div>
    );
  }

  const hasBackendAuthorizedWorkspace =
    !workspaceError &&
    !workspaceData.accessDenied &&
    !workspaceData.isPlaceholder;
  const isEnrolledInCohort =
    role === 'INSTRUCTOR' ||
    role === 'ADMIN' ||
    hasBackendAuthorizedWorkspace ||
    (hasCohortInContext && !isExplicitNotEnrolled);

  if (!isEnrolledInCohort) {
    return (
      <div className="max-w-2xl mx-auto px-6 py-16 text-center space-y-5">
        <div className="w-14 h-14 rounded-2xl bg-amber-500/10 text-[#F59E0B] flex items-center justify-center mx-auto">
          <Lock className="w-7 h-7" />
        </div>
        <div className="space-y-2">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-amber-500/10 text-amber-700 dark:text-amber-300 font-mono text-xs font-bold">
            YÊU CẦU GHI DANH LỚP HỌC
          </div>
          <h1 className="text-xl sm:text-2xl font-bold text-[#0F172A] dark:text-[#ECFDF5]">
            Bạn chưa ghi danh vào Không gian Lớp học đợt {cohort.code}
          </h1>
          <p className="text-xs sm:text-sm text-[#475569] dark:text-[#94A3B8] leading-relaxed">
            Không gian lớp học, video bài giảng, tài liệu nội bộ và phòng thi cuối khóa của đợt{' '}
            <strong className="font-mono text-[#059669] dark:text-[#34D399]">{cohort.code}</strong>{' '}
            ({course.title}) chỉ dành cho học viên đã hoàn tất đăng ký và thanh toán học phí.
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
          <button
            type="button"
            onClick={() => navigate(`/checkout/${cohort.code}`)}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#10B981] hover:bg-[#059669] text-white text-xs sm:text-sm font-semibold transition-colors cursor-pointer shadow-xs"
          >
            <span>Đăng ký &amp; Thanh toán đợt {cohort.code}</span>
          </button>
          <button
            type="button"
            onClick={() =>
              navigate(course.slug ? `/courses/${course.slug}` : '/courses')
            }
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] text-xs sm:text-sm font-semibold text-[#0F172A] dark:text-[#ECFDF5] cursor-pointer"
          >
            <span>Xem chi tiết khóa học</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 pb-28 space-y-6">
      {/* Top Breadcrumb & Back */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <button
          type="button"
          onClick={() => navigate('/app')}
          className="inline-flex items-center gap-2 text-xs font-semibold text-[#475569] dark:text-[#94A3B8] hover:text-[#10B981] cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Quay lại Góc Học Tập Của Tôi</span>
        </button>

        <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
          <span className="px-2.5 py-1 rounded bg-[#D1FAE5] dark:bg-emerald-950 text-[#065F46] dark:text-emerald-300 font-bold">
            LỚP HỌC ĐỢT {cohort.code}
          </span>
          <span className="px-2.5 py-1 rounded bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24]">
            Lịch học cố định: {formatScheduleSlots(cohort.scheduleSlots)}
          </span>
        </div>
      </div>

      {/* Cohort Header Banner */}
      <section className="rounded-2xl bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] p-6 sm:p-8 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div className="space-y-2.5 max-w-3xl">
            <div className="text-xs font-semibold text-[#059669] dark:text-[#34D399]">
              KHÔNG GIAN LỚP HỌC ĐỒNG HÀNH · LỘ TRÌNH {course.syllabusTemplate.length} BUỔI HỌC
            </div>
            <h1 className="text-2xl sm:text-3xl font-bold text-[#0F172A] dark:text-[#ECFDF5]">
              {course.title} — {cohort.name}
            </h1>
            <p className="text-xs sm:text-sm text-[#475569] dark:text-[#94A3B8]">
              Khai giảng: {cohort.startDate} — Kết thúc dự kiến: {cohort.endDate} · Đã hoàn thành{' '}
              <strong className="font-mono text-[#10B981]">
                {completedCount}/{workspaceSessions.length}
              </strong>{' '}
              buổi học (yêu cầu vượt qua bài kiểm tra năng lực &ge; 70% cuối mỗi buổi).
            </p>
            {cohort.scheduleSlots && cohort.scheduleSlots.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <span className="text-xs font-semibold text-[#475569] dark:text-[#94A3B8]">
                  Các ca học trong tuần:
                </span>
                {cohort.scheduleSlots.map((slot, idx) => (
                  <span
                    key={`${cohort.id}-ws-slot-${idx}`}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#10B981]/40 text-xs font-mono font-bold text-[#065F46] dark:text-[#34D399]"
                  >
                    <Clock className="w-3.5 h-3.5 text-[#10B981]" />
                    <span>
                      {getDayOfWeekLabel(slot.dayOfWeek)} ({slot.startTime} - {slot.endTime})
                    </span>
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Teaching Staff Badges */}
          <div className="flex flex-wrap items-center gap-4 shrink-0">
            {cohort.staff.map((st) => (
              <div
                key={st.id}
                className="flex items-center gap-3 p-3 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24]"
              >
                <AvatarWithFallback
                  src={st.avatarUrl}
                  name={st.fullName}
                  className="w-10 h-10 rounded-full"
                />
                <div className="text-xs">
                  <div className="font-semibold text-[#059669] dark:text-[#34D399]">
                    Giảng viên phụ trách chính
                  </div>
                  <div className="font-bold text-[#0F172A] dark:text-[#ECFDF5]">{st.fullName}</div>
                  <div className="text-[11px] text-[#475569] dark:text-[#94A3B8]">
                    {st.organization}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* 3 Workspace Sub-Tabs (Gộp gọn toàn bộ Hỏi đáp vào trong Phòng Học Video của từng buổi) */}
        <div
          role="tablist"
          aria-label="Chuyển đổi phân khu trong lớp học"
          className="flex flex-wrap items-center gap-2 pt-4 border-t border-[#E2ECE7] dark:border-[#1E2D24]"
        >
          {[
            { id: 'SYLLABUS', label: '1. Lộ trình từng buổi học & Phòng học Video' },
            { id: 'MATERIALS', label: '2. Tài liệu & Học liệu của lớp' },
            { id: 'CERTIFICATE', label: '3. Thi cuối khóa, Đánh giá & Chứng chỉ tốt nghiệp' },
          ].map((t) => {
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                role="tab"
                aria-selected={active}
                type="button"
                onClick={() => setActiveTab(t.id as typeof activeTab)}
                className={`px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#10B981] text-white'
                    : 'bg-[#F7FBF9] dark:bg-[#090F0C] text-[#475569] dark:text-[#94A3B8] border border-[#E2ECE7] dark:border-[#1E2D24] hover:border-[#10B981]'
                }`}
              >
                {t.label}
              </button>
            );
          })}
        </div>
      </section>

      {/* TAB 1: SYLLABUS & VIDEO SESSIONS */}
      {activeTab === 'SYLLABUS' && (
        <div className="space-y-4">
          <div className="rounded-xl bg-[#D1FAE5]/70 dark:bg-emerald-950/70 border border-[#10B981] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2.5 text-[#065F46] dark:text-emerald-200 font-medium">
              <ShieldCheck className="w-5 h-5 text-[#10B981] shrink-0" />
              <span>
                <strong>Quy tắc hoàn thành buổi học:</strong> Để được tính hoàn thành một buổi học, bạn cần đạt tối thiểu{' '}
                <strong className="font-mono">70% (7.0/10)</strong> bài kiểm tra trắc nghiệm cuối buổi. Hoàn thành trọn vẹn{' '}
                <strong className="font-mono">{workspaceSessions.length}/{workspaceSessions.length}</strong> buổi sẽ mở khóa Kỳ thi Tốt nghiệp cuối khóa!
              </span>
            </div>
            <span className="font-mono font-bold text-[#065F46] dark:text-emerald-300 shrink-0">
              Tiến độ: {completedCount}/{workspaceSessions.length} buổi đã hoàn thành
            </span>
          </div>

          <div className="space-y-3">
            {workspaceSessions.map((sess) => {
              const hasSavedVideo = Boolean((sess.videoR2Key || '').trim());
              const effectiveStatus =
                sess.status === 'REPLAY_READY' && !hasSavedVideo
                  ? 'SCHEDULED'
                  : sess.status;
              const furthestWatchedSec = Math.max(
                sess.maxWatchedSec ?? 0,
                sess.lastPositionSec ?? 0
              );
              const rawWatchPct =
                (furthestWatchedSec / Math.max(1, sess.durationSeconds || 60)) * 100;
              const watchPct =
                rawWatchPct >= 95 ? 100 : Math.min(100, Math.round(rawWatchPct));

              const cleanSessTitle = (sess.title || '')
                .replace(/^Buổi\s+\d+\s*(?:\([^)]*\))?\s*:\s*/i, '')
                .trim() || sess.title;

              const formatDateTimeShort = (iso: string) => {
                if (!iso) return '';
                const d = new Date(iso);
                if (Number.isNaN(d.getTime())) return iso;
                const timePart = d.toLocaleTimeString('vi-VN', {
                  hour: '2-digit',
                  minute: '2-digit',
                  hour12: false,
                  timeZone: 'Asia/Ho_Chi_Minh',
                });
                const datePart = d.toLocaleDateString('vi-VN', {
                  day: '2-digit',
                  month: '2-digit',
                  year: 'numeric',
                  timeZone: 'Asia/Ho_Chi_Minh',
                });
                return `${timePart}, ${datePart}`;
              };

              const formatTimeRange = (startIso: string, endIso: string) => {
                const sd = new Date(startIso);
                const ed = new Date(endIso);
                if (Number.isNaN(sd.getTime())) {
                  return endIso ? `${startIso} – ${endIso}` : startIso;
                }
                const startTime = sd.toLocaleTimeString('vi-VN', {
                  hour: '2-digit',
                  minute: '2-digit',
                  hour12: false,
                  timeZone: 'Asia/Ho_Chi_Minh',
                });
                const dateStr = sd.toLocaleDateString('vi-VN', {
                  day: '2-digit',
                  month: '2-digit',
                  year: 'numeric',
                  timeZone: 'Asia/Ho_Chi_Minh',
                });
                if (Number.isNaN(ed.getTime())) {
                  return `${startTime} · ${dateStr}`;
                }
                const endTime = ed.toLocaleTimeString('vi-VN', {
                  hour: '2-digit',
                  minute: '2-digit',
                  hour12: false,
                  timeZone: 'Asia/Ho_Chi_Minh',
                });
                return `${startTime} – ${endTime} · ${dateStr}`;
              };

              const startLabel = formatDateTimeShort(sess.scheduledStart);
              const rangeLabel = formatTimeRange(sess.scheduledStart, sess.scheduledEnd);

              return (
                <article
                  key={sess.id}
                  className={`rounded-xl bg-white dark:bg-[#111A15] border p-5 transition-all ${
                    effectiveStatus === 'LIVE'
                      ? 'border-2 border-[#EF4444]'
                      : sess.isCompleted
                      ? 'border-[#10B981]/60'
                      : 'border-[#E2ECE7] dark:border-[#1E2D24]'
                  }`}
                >
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                    <div className="space-y-2 max-w-3xl">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-mono font-bold px-2.5 py-0.5 rounded bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24]">
                          Buổi {sess.sessionOrder.toString().padStart(2, '0')}
                        </span>

                        {effectiveStatus === 'REPLAY_READY' && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded bg-[#D1FAE5] dark:bg-emerald-950 text-[#065F46] dark:text-emerald-300 font-semibold">
                            <CheckCircle2 className="w-3.5 h-3.5 text-[#10B981]" />
                            <span>Đã có video bài giảng · Đã xem {watchPct}%</span>
                          </span>
                        )}

                        {effectiveStatus === 'LIVE' && (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded bg-red-500/15 text-[#EF4444] font-mono font-bold">
                            <span className="w-2 h-2 rounded-full bg-[#EF4444] animate-pulse" />
                            <span>ĐANG HỌC TRỰC TUYẾN NGAY LÚC NÀY</span>
                          </span>
                        )}

                        {effectiveStatus === 'SCHEDULED' && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-[#475569] dark:text-[#94A3B8] font-medium">
                            <Lock className="w-3.5 h-3.5" />
                            <span>Chưa tới giờ mở lớp ({startLabel})</span>
                          </span>
                        )}

                        {sess.isCompleted ? (
                          <span className="font-mono font-bold text-[#10B981]">
                            ✓ Đã hoàn thành · Bài kiểm tra: {sess.quizScore}/100
                          </span>
                        ) : (
                          effectiveStatus === 'REPLAY_READY' && (
                            <span className="font-mono font-semibold text-[#F59E0B]">
                              • Đang mở bài kiểm tra cuối buổi (Cần đạt &ge; 70% để hoàn thành)
                            </span>
                          )
                        )}
                      </div>

                      <h2 className="text-base sm:text-lg font-bold text-[#0F172A] dark:text-[#ECFDF5]">
                        {cleanSessTitle}
                      </h2>

                      <p className="text-xs text-[#475569] dark:text-[#94A3B8] leading-relaxed">
                        {formatCleanSummaryText(sess.aiSummaryMd)}
                      </p>

                      <div className="flex flex-wrap items-center gap-4 text-[11px] text-[#475569] dark:text-[#94A3B8] pt-1">
                        <span className="inline-flex items-center gap-1">
                          <Calendar className="w-3.5 h-3.5 text-[#10B981]" />
                          <span>{rangeLabel}</span>
                        </span>
                        <span>·</span>
                        <span>Giảng viên: {sess.hostInstructorName}</span>
                        <span>·</span>
                        <span>{sess.attachmentsCount} tài liệu đính kèm</span>
                      </div>
                    </div>

                    {/* Action Buttons */}
                    <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                      {effectiveStatus === 'LIVE' && (
                        <button
                          type="button"
                          onClick={() => navigate(`/live/${sess.id}`)}
                          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#EF4444] hover:bg-red-600 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
                        >
                          <Play className="w-3.5 h-3.5 fill-current" />
                          <span>Vào Phòng Học Trực Tuyến Ngay</span>
                        </button>
                      )}

                      {effectiveStatus === 'REPLAY_READY' && (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              navigate(`/app/cohorts/${cohort.id}/sessions/${sess.id}`)
                            }
                            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#10B981] hover:bg-[#059669] text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
                          >
                            <Play className="w-3.5 h-3.5 fill-current" />
                            <span>
                              Xem Video &amp; Hỏi Trợ Giảng AI (Phút {formatTimestamp(sess.lastPositionSec)})
                            </span>
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              navigate(
                                `/app/assessments/${
                                  sess.assessmentId || `quiz-${sess.id}`
                                }`
                              )
                            }
                            className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] hover:border-[#10B981] text-xs font-semibold text-[#0F172A] dark:text-[#ECFDF5] cursor-pointer whitespace-nowrap"
                          >
                            <Award className="w-3.5 h-3.5 text-[#10B981]" />
                            <span>
                              {sess.isCompleted
                                ? `Làm lại bài kiểm tra (${sess.quizScore}/100)`
                                : 'Làm bài kiểm tra cuối buổi'}
                            </span>
                          </button>
                        </>
                      )}

                      {effectiveStatus === 'SCHEDULED' && (
                        <span className="px-4 py-2.5 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] text-xs font-semibold text-[#475569] dark:text-[#94A3B8]">
                          Mở phòng lúc {startLabel}
                        </span>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      )}

      {/* TAB 2: TÀI LIỆU & HỌC LIỆU CỦA LỚP */}
      {activeTab === 'MATERIALS' && (
        <div className="space-y-5">
          <div className="rounded-xl bg-[#D1FAE5]/60 dark:bg-emerald-950/60 border border-[#10B981] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-xs">
            <div className="flex items-center gap-2.5 text-[#065F46] dark:text-emerald-200">
              <Sparkles className="w-5 h-5 text-[#10B981] shrink-0" />
              <span>
                <strong>Mẹo học tập:</strong> Toàn bộ phần <strong>Hỏi Trợ giảng AI</strong> và{' '}
                <strong>Thảo luận lớp gắn theo mốc giây video</strong> đã được tích hợp trực tiếp ở cột bên phải trong{' '}
                <strong>Phòng Học Video</strong> của từng buổi học để bạn vừa xem vừa hỏi bài tiện lợi nhất!
              </span>
            </div>
            {workspaceSessions.some(
              (s) => s.status === 'REPLAY_READY' && Boolean((s.videoR2Key || '').trim())
            ) && (
              <button
                type="button"
                onClick={() => {
                  const targetVideoSession =
                    workspaceSessions.find(
                      (s) => s.status === 'REPLAY_READY' && Boolean((s.videoR2Key || '').trim())
                    ) ?? workspaceSessions[0];
                  if (targetVideoSession) {
                    navigate(
                      `/app/cohorts/${cohort.id}/sessions/${targetVideoSession.id}`
                    );
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#10B981] hover:bg-[#059669] text-white font-bold shrink-0 cursor-pointer"
              >
                <Video className="w-3.5 h-3.5" />
                <span>Mở Phòng Học Video Đã Có Bản Ghi →</span>
              </button>
            )}
          </div>

          <div className="rounded-xl bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-lg font-bold text-[#0F172A] dark:text-[#ECFDF5]">
                  Kho Tài Liệu, Slide Bài Giảng &amp; Mã Nguồn Thực Hành ({workspaceMaterials.length} học liệu)
                </h2>
                <p className="text-xs text-[#475569] dark:text-[#94A3B8]">
                  Tài liệu chuẩn do Học viện và Giảng viên biên soạn riêng cho từng buổi học của lớp {cohort.code}.
                </p>
              </div>
              {downloadToast && (
                <span className="px-3 py-1.5 rounded-lg bg-[#D1FAE5] dark:bg-emerald-950 text-[#065F46] dark:text-emerald-300 text-xs font-bold">
                  ✓ {downloadToast}
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {workspaceMaterials.map((mat) => {
                const matchedSession =
                  workspaceSessions.find((s) => s.sessionOrder === mat.sessionOrder) ??
                  workspaceSessions[0];
                return (
                  <div
                    key={mat.id}
                    className="p-4 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] flex flex-col justify-between gap-3"
                  >
                    <div className="flex items-start gap-3">
                      <div className="w-10 h-10 rounded-lg bg-[#D1FAE5] dark:bg-emerald-950 text-[#059669] dark:text-[#34D399] flex items-center justify-center shrink-0">
                        <FileText className="w-5 h-5" />
                      </div>
                      <div className="min-w-0 space-y-1">
                        <div className="text-xs font-mono font-bold text-[#059669] dark:text-[#34D399]">
                          Buổi {mat.sessionOrder} · {mat.fileType} ({mat.fileSize})
                        </div>
                        <div className="text-sm font-bold text-[#0F172A] dark:text-[#ECFDF5]">
                          {mat.title}
                        </div>
                        <div className="text-[11px] text-[#475569] dark:text-[#94A3B8]">
                          Cập nhật: {mat.updatedAt}
                        </div>
                      </div>
                    </div>

                    <div className="pt-2 border-t border-[#E2ECE7] dark:border-[#1E2D24] flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          navigate(`/app/cohorts/${cohort.id}/sessions/${matchedSession.id}`)
                        }
                        className="text-xs font-semibold text-[#059669] dark:text-[#34D399] hover:underline cursor-pointer"
                      >
                        Xem video &amp; hỏi đáp buổi này →
                      </button>

                      <a
                        href={mat.downloadUrl || '#'}
                        download={mat.title}
                        onClick={(e) => {
                          if (!mat.downloadUrl || mat.downloadUrl.startsWith('#')) {
                            e.preventDefault();
                          }
                          setDownloadToast(`Đã tải xuống "${mat.title}"`);
                          setTimeout(() => setDownloadToast(null), 3000);
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] hover:border-[#10B981] text-xs font-semibold text-[#0F172A] dark:text-[#ECFDF5] cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5 text-[#10B981]" />
                        <span>Tải tài liệu</span>
                      </a>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: THI CUỐI KHÓA (25 CÂU) & CHỨNG CHỈ TỐT NGHIỆP */}
      {activeTab === 'CERTIFICATE' && (
        <div className="space-y-8">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <div className="lg:col-span-6 rounded-xl bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] p-6 space-y-5">
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-md bg-[#D1FAE5] dark:bg-emerald-950 text-[#065F46] dark:text-emerald-300 font-mono text-xs font-bold">
                PHÒNG THI CUỐI KHÓA · KIỂM ĐỊNH NĂNG LỰC CÓ GIÁM SÁT AI
              </div>
              <h2 className="text-xl font-bold text-[#0F172A] dark:text-[#ECFDF5]">
                Kỳ Thi Tốt Nghiệp Cuối Khóa &amp; Cấp Bằng Điện Tử Chữ Ký Số
              </h2>
              <p className="text-xs sm:text-sm text-[#475569] dark:text-[#94A3B8] leading-relaxed">
                Để đảm bảo giá trị thực chất và sự công bằng cho tấm bằng tốt nghiệp của bạn, bài thi cuối khóa được thực hiện trong chế độ toàn màn hình có Camera đồng hành giám sát.
              </p>

              <div className="p-4 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] space-y-2 text-xs">
                <div className="font-semibold text-[#0F172A] dark:text-[#ECFDF5]">
                  Trạng thái điều kiện dự thi của bạn:
                </div>
                <div className="flex items-center justify-between">
                  <span>• Số buổi học đã hoàn thành (vượt Quiz &ge; 70%):</span>
                  <span className="font-mono font-bold text-[#10B981]">
                    {completedCount}/{workspaceSessions.length} buổi
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span>• Trạng thái mở khóa phòng thi tốt nghiệp:</span>
                  <span
                    className={`font-mono font-bold ${
                      canTakeFinalExam || isFinalExamLocked ? 'text-[#10B981]' : 'text-[#F59E0B]'
                    }`}
                  >
                    {canTakeFinalExam || isFinalExamLocked
                      ? 'Đủ điều kiện dự thi'
                      : `Cần hoàn thành đủ ${workspaceSessions.length} buổi`}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span>• Quyền lợi khi vượt qua kỳ thi tốt nghiệp:</span>
                  <span className="font-mono font-bold text-[#059669] dark:text-[#34D399]">
                    Bằng Tốt Nghiệp PDF (HMAC-SHA256)
                  </span>
                </div>
              </div>

              {isFinalExamLocked ? (
                <div className="space-y-3">
                  <div className="p-3.5 rounded-xl bg-[#D1FAE5] dark:bg-emerald-950/90 border border-[#10B981] text-xs text-[#065F46] dark:text-emerald-300 font-semibold flex items-center justify-between gap-2">
                    <span>
                      ✓ Bạn đã vượt qua kỳ thi tốt nghiệp cuối khóa và được cấp Bằng Chứng Nhận Tốt Nghiệp chính thức.
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      navigate(`/app/assessments/${resolvedFinalExamId}/results`)
                    }
                    className="w-full py-3 px-5 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#10B981] text-xs sm:text-sm font-bold text-[#059669] dark:text-[#34D399] cursor-pointer"
                  >
                    Xem lại Bảng điểm Kỳ thi Tốt nghiệp →
                  </button>
                </div>
              ) : !canTakeFinalExam && role === 'STUDENT' ? (
                <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/40 text-xs text-amber-800 dark:text-amber-300 font-semibold">
                  Bạn cần hoàn thành đầy đủ {workspaceSessions.length}/{workspaceSessions.length} buổi học trước khi vào phòng thi tốt nghiệp cuối khóa.
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() =>
                    navigate(`/app/exams/${resolvedFinalExamId}/proctored`)
                  }
                  className="w-full py-3 px-5 rounded-xl bg-[#10B981] hover:bg-[#059669] text-white text-xs sm:text-sm font-bold cursor-pointer"
                >
                  Vào Phòng Thi Cuối Khóa (Có Camera Giám Sát) →
                </button>
              )}

              {/* Course Review Form for Enrolled Students */}
              {role === 'STUDENT' && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (reviewComment.trim().length < 5 || isSubmittingReview) return;
                    setIsSubmittingReview(true);
                    setReviewFeedbackMsg(null);
                    try {
                      await studentLearningApi.submitCohortReview(
                        cohort.id,
                        reviewRating,
                        reviewComment.trim()
                      );
                      setReviewFeedbackMsg('Cảm ơn bạn! Đánh giá khóa học đã được lưu lên hệ thống.');
                      setReviewComment('');
                    } catch (err) {
                      setReviewFeedbackMsg(
                        err instanceof Error ? err.message : 'Không thể gửi đánh giá lúc này.'
                      );
                    } finally {
                      setIsSubmittingReview(false);
                    }
                  }}
                  className="pt-5 border-t border-[#E2ECE7] dark:border-[#1E2D24] space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-[#0F172A] dark:text-[#ECFDF5]">
                      Gửi đánh giá chất lượng khóa học ({cohort.code})
                    </span>
                    <div className="flex items-center gap-1">
                      {[1, 2, 3, 4, 5].map((star) => (
                        <button
                          key={star}
                          type="button"
                          onClick={() => setReviewRating(star)}
                          className={`px-2 py-0.5 rounded text-xs font-mono font-bold cursor-pointer ${
                            star <= reviewRating
                              ? 'bg-amber-400 text-slate-950'
                              : 'bg-slate-200 dark:bg-slate-800 text-slate-500'
                          }`}
                        >
                          {star}★
                        </button>
                      ))}
                    </div>
                  </div>
                  <textarea
                    rows={2}
                    value={reviewComment}
                    onChange={(e) => setReviewComment(e.target.value)}
                    placeholder="Chia sẻ trải nghiệm học tập thực tế của bạn cùng giảng viên & trợ giảng AI..."
                    className="w-full px-3 py-2 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] text-xs"
                  />
                  {reviewFeedbackMsg && (
                    <p className="text-xs font-semibold text-[#059669] dark:text-[#34D399]">
                      {reviewFeedbackMsg}
                    </p>
                  )}
                  <button
                    type="submit"
                    disabled={isSubmittingReview || reviewComment.trim().length < 5}
                    className="px-4 py-2 rounded-lg bg-[#0F172A] dark:bg-white/10 text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
                  >
                    {isSubmittingReview ? 'Đang gửi...' : 'Gửi đánh giá khóa học'}
                  </button>
                </form>
              )}
            </div>

            {primaryCert && (
              <div className="lg:col-span-6 rounded-xl bg-white dark:bg-[#111A15] border-2 border-[#10B981] p-6 space-y-5">
                <div className="flex items-center gap-3.5">
                  <CompetencyVerifiedShield className="w-14 h-14 shrink-0" />
                  <div>
                    <div className="text-xs font-mono font-bold text-[#059669] dark:text-[#34D399]">
                      CHỨNG CHỈ TỐT NGHIỆP CÁ NHÂN · ĐÃ CẤP CHÍNH CHỦ
                    </div>
                    <h2 className="text-lg font-bold text-[#0F172A] dark:text-[#ECFDF5]">
                      {primaryCert.courseTitle}
                    </h2>
                  </div>
                </div>

                <div className="p-4 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] space-y-2 text-xs font-mono">
                  <div>Học viên sở hữu: {primaryCert.studentName}</div>
                  <div>Mã chứng chỉ: {primaryCert.certificateCode}</div>
                  <div>
                    Điểm tổng kết: {primaryCert.finalScore}/100 (
                    {getAcademicClassification(primaryCert.finalScore).vi})
                  </div>
                  <div className="text-[#059669] dark:text-[#34D399] truncate">
                    Mã xác thực: {primaryCert.verificationSignature}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setStudentSidebarTab('CERTIFICATES_ORDERS');
                    navigate('/app/certificates');
                  }}
                  className="w-full py-3 px-5 rounded-xl bg-[#0F172A] dark:bg-white text-white dark:text-[#0F172A] text-xs sm:text-sm font-bold cursor-pointer"
                >
                  Mở Bằng Tốt Nghiệp Trong Góc Học Tập →
                </button>
              </div>
            )}
          </div>

          {/* Full Ceremonial Diploma Preview & PDF Export for Learner */}
          {primaryCert && (
            <GraduationCertificateDiploma certificate={primaryCert} showActionHeader={true} />
          )}
        </div>
      )}
    </div>
  );
};
