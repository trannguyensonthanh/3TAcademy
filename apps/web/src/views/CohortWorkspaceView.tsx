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
import { CoverArt } from '../components/ui';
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
    } as unknown as Awaited<ReturnType<typeof studentLearningApi.getCohortWorkspace>>,
    [cohortId, role, currentUser?.id]
  );

  const cohort = workspaceData.cohort ?? fallbackCohort;
  const course = workspaceData.course ?? fallbackCourse;
  const resolvedFinalExamId =
    workspaceData.finalExamId || `final-exam-${cohort.id}`;

  const { data: finalExamResult } = useAsyncData(
    () =>
      !workspaceData.isPlaceholder &&
      workspaceData.finalExamId &&
      // Backend cũ không có cờ này (undefined) -> vẫn gọi như trước; chỉ bỏ qua khi chắc chắn chưa nộp bài
      workspaceData.finalExamAttempted !== false
        ? assessmentApi.getAssessmentResult(workspaceData.finalExamId)
        : Promise.resolve(null),
    [workspaceData.isPlaceholder, workspaceData.finalExamId, workspaceData.finalExamAttempted]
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
  const quizPassPct = workspaceData.academicPolicy?.sessionQuizPassPct ?? 70;
  const quizPassOutOf10 = (quizPassPct / 10).toFixed(1);
  const requiredSessionsCount =
    workspaceData.requiredSessionsCount ??
    (workspaceSessions.length > 0
      ? Math.max(
          1,
          Math.ceil(
            (workspaceSessions.length *
              (workspaceData.academicPolicy?.requiredSessionCompletionPct ?? 100)) /
              100
          )
        )
      : 0);
  const primaryCert = Object.values(certificates).find(
    (c) => c.cohortCode === cohort.code && !c.isRevoked
  );
  const canTakeFinalExam =
    Boolean(workspaceData.eligibleForFinalExam) ||
    (workspaceSessions.length > 0 && completedCount >= requiredSessionsCount);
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
        <div className="w-8 h-8 rounded-full border-2 border-brand border-t-transparent animate-spin mx-auto" />
        <p className="text-sm font-semibold text-ink dark:text-ink-dark">
          Đang tải không gian lớp học {cohort.code || ''}...
        </p>
      </div>
    );
  }

  if (hasNonEnrollmentError) {
    return (
      <div className="max-w-2xl mx-auto px-6 py-16 text-center space-y-5">
        <div className="space-y-2">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-warning/10 text-warning-strong dark:text-warning-bright text-xs font-semibold">
            Không tải được lớp học
          </div>
          <h1 className="text-xl sm:text-2xl font-bold text-ink dark:text-ink-dark">
            Lớp {cohort.code || cohortId} tạm thời gián đoạn
          </h1>
          <p className="text-sm text-muted dark:text-muted-dark leading-relaxed">
            {workspaceError}
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
          <button
            type="button"
            onClick={() => void refetchWorkspace()}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs sm:text-sm font-semibold transition-colors cursor-pointer shadow-card"
          >
            <span>Thử tải lại lớp học</span>
          </button>
          <button
            type="button"
            onClick={() => navigate('/app')}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark text-xs sm:text-sm font-semibold text-ink dark:text-ink-dark cursor-pointer"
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
        <div className="w-14 h-14 rounded-2xl bg-amber-500/10 text-warning flex items-center justify-center mx-auto">
          <Lock className="w-7 h-7" />
        </div>
        <div className="space-y-2">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-warning/10 text-warning-strong dark:text-warning-bright text-xs font-semibold">
            Cần ghi danh
          </div>
          <h1 className="text-xl sm:text-2xl font-bold text-ink dark:text-ink-dark">
            Bạn chưa ghi danh đợt {cohort.code}
          </h1>
          <p className="text-sm text-muted dark:text-muted-dark leading-relaxed">
            Lớp học, video và phòng thi của đợt{' '}
            <strong className="font-mono text-brand-hover dark:text-brand-bright">{cohort.code}</strong>{' '}
            chỉ dành cho học viên đã ghi danh.
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
          <button
            type="button"
            onClick={() => navigate(`/checkout/${cohort.code}`)}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs sm:text-sm font-semibold transition-colors cursor-pointer shadow-card"
          >
            <span>Ghi danh đợt {cohort.code}</span>
          </button>
          <button
            type="button"
            onClick={() =>
              navigate(course.slug ? `/courses/${course.slug}` : '/courses')
            }
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark text-xs sm:text-sm font-semibold text-ink dark:text-ink-dark cursor-pointer"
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
          className="inline-flex items-center gap-2 text-xs font-semibold text-muted dark:text-muted-dark hover:text-brand cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Quay lại Góc Học Tập Của Tôi</span>
        </button>

        <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
          <span className="px-2.5 py-1 rounded bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright font-bold">
Lớp {cohort.code}
          </span>
          <span className="px-2.5 py-1 rounded bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card">
            Lịch học cố định: {formatScheduleSlots(cohort.scheduleSlots)}
          </span>
        </div>
      </div>

      {/* Cohort Header Banner */}
      <section className="rounded-2xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card overflow-hidden">
        {/* Ảnh bìa hero + tiêu đề lớp */}
        <div className="relative">
          <CoverArt
            seed={`${course.category} ${course.title}`}
            rounded="rounded-none"
            className="min-h-[190px] w-full"
            iconClassName="w-40 h-40"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-black/25 to-transparent" />
          <div className="absolute inset-0 p-6 sm:p-8 flex flex-col justify-end gap-1.5">
            <div className="text-xs font-semibold text-white/80">
              Lộ trình {course.syllabusTemplate.length} buổi
            </div>
            <h1 className="text-2xl sm:text-3xl font-bold text-white leading-snug max-w-3xl">
              {course.title}
            </h1>
            <p className="text-sm text-white/85">
              Đã hoàn thành{' '}
              <strong className="font-semibold text-white">
                {completedCount}/{workspaceSessions.length}
              </strong>{' '}
              buổi · Khai giảng {cohort.startDate}
            </p>
          </div>
        </div>

        <div className="p-6 sm:p-8 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          {/* Teaching Staff Badges */}
          <div className="flex flex-wrap items-center gap-4 shrink-0">
            {cohort.staff.map((st) => (
              <div
                key={st.id}
                className="flex items-center gap-3 p-3 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark"
              >
                <AvatarWithFallback
                  src={st.avatarUrl}
                  name={st.fullName}
                  className="w-10 h-10 rounded-full"
                />
                <div className="text-xs">
                  <div className="font-semibold text-brand-hover dark:text-brand-bright">
                    Giảng viên phụ trách
                  </div>
                  <div className="font-bold text-ink dark:text-ink-dark">{st.fullName}</div>
                  <div className="text-[11px] text-muted dark:text-muted-dark">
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
          className="flex flex-wrap items-center gap-2 pt-4 border-t border-line dark:border-line-dark"
        >
          {[
            { id: 'SYLLABUS', label: 'Buổi học' },
            { id: 'MATERIALS', label: 'Tài liệu lớp' },
            { id: 'CERTIFICATE', label: 'Thi & Chứng chỉ' },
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
                    ? 'bg-brand text-white'
                    : 'bg-canvas dark:bg-canvas-dark text-muted dark:text-muted-dark border border-line dark:border-line-dark hover:border-brand'
                }`}
              >
                {t.label}
              </button>
            );
          })}
        </div>
        </div>
      </section>

      {/* TAB 1: SYLLABUS & VIDEO SESSIONS */}
      {activeTab === 'SYLLABUS' && (
        <div className="space-y-4">
          <div className="rounded-xl bg-brand-soft/70 dark:bg-brand-soft-dark border border-brand p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2.5 text-brand-strong dark:text-brand-bright font-medium">
              <ShieldCheck className="w-5 h-5 text-brand shrink-0" />
              <span>
                Đạt <strong className="font-semibold">≥ {quizPassPct}%</strong> mỗi buổi và hoàn thành{' '}
                <strong className="font-semibold">{requiredSessionsCount}/{workspaceSessions.length}</strong> buổi để mở thi tốt nghiệp.
              </span>
            </div>
          </div>

          <div className="flex items-baseline justify-between gap-3 pt-2">
            <h2 className="text-lg font-bold text-ink dark:text-ink-dark">Lộ trình buổi học</h2>
            <span className="text-xs text-muted dark:text-muted-dark">
              {workspaceSessions.length} buổi
            </span>
          </div>

          <div className="space-y-2.5">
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
                  className={`rounded-xl bg-white dark:bg-surface-dark border p-4 transition-all flex items-center gap-4 ${
                    effectiveStatus === 'LIVE'
                      ? 'border-2 border-danger'
                      : sess.isCompleted
                      ? 'border-brand/50'
                      : 'border-line dark:border-line-dark'
                  }`}
                >
                  {/* Ô số buổi + trạng thái */}
                  <div
                    className={`w-12 h-12 rounded-xl flex flex-col items-center justify-center shrink-0 ${
                      effectiveStatus === 'LIVE'
                        ? 'bg-danger text-white'
                        : sess.isCompleted
                        ? 'bg-brand-soft dark:bg-brand-soft-dark text-brand'
                        : effectiveStatus === 'REPLAY_READY'
                        ? 'bg-canvas dark:bg-canvas-dark text-brand border border-line dark:border-line-dark'
                        : 'bg-canvas dark:bg-canvas-dark text-muted dark:text-muted-dark border border-line dark:border-line-dark'
                    }`}
                  >
                    {effectiveStatus === 'LIVE' ? (
                      <Play className="w-5 h-5 fill-current" />
                    ) : sess.isCompleted ? (
                      <CheckCircle2 className="w-5 h-5" />
                    ) : effectiveStatus === 'SCHEDULED' ? (
                      <Lock className="w-4 h-4" />
                    ) : (
                      <Play className="w-5 h-5 fill-current" />
                    )}
                    <span className="text-[10px] font-bold leading-none mt-0.5">
                      B{sess.sessionOrder.toString().padStart(2, '0')}
                    </span>
                  </div>

                  {/* Nội dung */}
                  <div className="min-w-0 flex-1">
                    <h3 className="text-sm sm:text-base font-bold text-ink dark:text-ink-dark leading-snug truncate">
                      {cleanSessTitle}
                    </h3>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted dark:text-muted-dark mt-1">
                      {effectiveStatus === 'LIVE' ? (
                        <span className="inline-flex items-center gap-1.5 font-semibold text-danger">
                          <span className="w-2 h-2 rounded-full bg-danger animate-pulse" />
                          Đang học trực tuyến
                        </span>
                      ) : sess.isCompleted ? (
                        <span className="font-semibold text-brand">
                          ✓ Hoàn thành · Kiểm tra {sess.quizScore}/100
                        </span>
                      ) : effectiveStatus === 'REPLAY_READY' ? (
                        <span className="font-semibold text-warning-strong">
                          Cần đạt ≥ {quizPassPct}% bài kiểm tra
                        </span>
                      ) : (
                        <span className="font-medium">Mở lúc {startLabel}</span>
                      )}
                      <span className="text-line dark:text-line-dark">·</span>
                      <span>{rangeLabel}</span>
                    </div>
                  </div>

                  {/* Hành động */}
                  <div className="flex items-center gap-2 shrink-0">
                    {effectiveStatus === 'LIVE' && (
                      <button
                        type="button"
                        onClick={() => navigate(`/live/${sess.id}`)}
                        className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-danger hover:bg-red-600 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
                      >
                        <Play className="w-3.5 h-3.5 fill-current" />
                        <span>Vào phòng</span>
                      </button>
                    )}

                    {effectiveStatus === 'REPLAY_READY' && (
                      <>
                        <button
                          type="button"
                          onClick={() =>
                            navigate(`/app/cohorts/${cohort.id}/sessions/${sess.id}`)
                          }
                          className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
                        >
                          <Play className="w-3.5 h-3.5 fill-current" />
                          <span>Xem lại</span>
                        </button>

                        <button
                          type="button"
                          onClick={() =>
                            navigate(
                              `/app/assessments/${sess.assessmentId || `quiz-${sess.id}`}`
                            )
                          }
                          title={sess.isCompleted ? 'Làm lại bài kiểm tra' : 'Làm bài kiểm tra cuối buổi'}
                          className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark hover:border-brand text-xs font-semibold text-ink dark:text-ink-dark cursor-pointer whitespace-nowrap"
                        >
                          <Award className="w-3.5 h-3.5 text-brand" />
                          <span className="hidden sm:inline">
                            {sess.isCompleted ? `${sess.quizScore}/100` : 'Kiểm tra'}
                          </span>
                        </button>
                      </>
                    )}

                    {effectiveStatus === 'SCHEDULED' && (
                      <span className="px-3 py-2 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark text-xs font-semibold text-muted dark:text-muted-dark whitespace-nowrap">
                        Chưa mở
                      </span>
                    )}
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
          <div className="rounded-xl bg-brand-soft/60 dark:bg-brand-soft-dark border border-brand p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-xs">
            <div className="flex items-center gap-2.5 text-brand-strong dark:text-brand-bright">
              <Sparkles className="w-5 h-5 text-brand shrink-0" />
              <span>
                <strong>Hỏi Trợ giảng AI</strong> và thảo luận lớp nằm ngay trong{' '}
                <strong>Phòng Học Video</strong> của mỗi buổi.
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
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-brand hover:bg-brand-hover text-white font-bold shrink-0 cursor-pointer"
              >
                <Video className="w-3.5 h-3.5" />
                <span>Mở Phòng Học Video Đã Có Bản Ghi</span>
              </button>
            )}
          </div>

          <div className="rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-lg font-bold text-ink dark:text-ink-dark">
                  Kho Tài Liệu, Slide Bài Giảng &amp; Mã Nguồn Thực Hành ({workspaceMaterials.length} học liệu)
                </h2>
              </div>
              {downloadToast && (
                <span className="px-3 py-1.5 rounded-lg bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright text-xs font-bold">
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
                    className="p-4 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark flex flex-col justify-between gap-3"
                  >
                    <div className="flex items-start gap-3">
                      <div className="w-10 h-10 rounded-lg bg-brand-soft dark:bg-brand-soft-dark text-brand-hover dark:text-brand-bright flex items-center justify-center shrink-0">
                        <FileText className="w-5 h-5" />
                      </div>
                      <div className="min-w-0 space-y-1">
                        <div className="text-xs tabular-nums font-bold text-brand-hover dark:text-brand-bright">
                          Buổi {mat.sessionOrder} · {mat.fileType} ({mat.fileSize})
                        </div>
                        <div className="text-sm font-bold text-ink dark:text-ink-dark">
                          {mat.title}
                        </div>
                        <div className="text-[11px] text-muted dark:text-muted-dark">
                          Cập nhật: {mat.updatedAt}
                        </div>
                      </div>
                    </div>

                    <div className="pt-2 border-t border-line dark:border-line-dark flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          navigate(`/app/cohorts/${cohort.id}/sessions/${matchedSession.id}`)
                        }
                        className="text-xs font-semibold text-brand-hover dark:text-brand-bright hover:underline cursor-pointer"
                      >
                        Xem video &amp; hỏi đáp buổi này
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
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card hover:border-brand text-xs font-semibold text-ink dark:text-ink-dark cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5 text-brand" />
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
            <div className="lg:col-span-6 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-6 space-y-5">
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright text-xs font-semibold">
                <ShieldCheck className="w-3.5 h-3.5" />
                Phòng thi cuối khóa
              </div>
              <h2 className="text-xl font-bold text-ink dark:text-ink-dark">
                Thi tốt nghiệp &amp; cấp bằng điện tử
              </h2>
              <p className="text-sm text-muted dark:text-muted-dark leading-relaxed">
                Thi toàn màn hình, có camera giám sát.
              </p>

              <div className="grid grid-cols-3 gap-3">
                <div className="p-3.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark">
                  <CheckCircle2 className="w-5 h-5 text-brand mb-2" />
                  <div className="text-lg font-bold text-ink dark:text-ink-dark tabular-nums leading-none">
                    {completedCount}/{workspaceSessions.length}
                  </div>
                  <div className="text-[11px] text-muted dark:text-muted-dark mt-1">
                    Buổi hoàn thành
                  </div>
                </div>

                <div
                  className={`p-3.5 rounded-xl border ${
                    canTakeFinalExam || isFinalExamLocked
                      ? 'bg-brand-soft dark:bg-brand-soft-dark border-brand/40'
                      : 'bg-canvas dark:bg-canvas-dark border-line dark:border-line-dark'
                  }`}
                >
                  {canTakeFinalExam || isFinalExamLocked ? (
                    <ShieldCheck className="w-5 h-5 text-brand mb-2" />
                  ) : (
                    <Lock className="w-5 h-5 text-warning-strong mb-2" />
                  )}
                  <div
                    className={`text-sm font-bold leading-tight ${
                      canTakeFinalExam || isFinalExamLocked
                        ? 'text-brand-strong dark:text-brand-bright'
                        : 'text-warning-strong'
                    }`}
                  >
                    {isFinalExamLocked
                      ? 'Đã tốt nghiệp'
                      : canTakeFinalExam
                      ? 'Đủ điều kiện'
                      : 'Chưa đủ'}
                  </div>
                  <div className="text-[11px] text-muted dark:text-muted-dark mt-1">
                    Điều kiện dự thi
                  </div>
                </div>

                <div className="p-3.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark">
                  <Award className="w-5 h-5 text-brand-hover dark:text-brand-bright mb-2" />
                  <div className="text-sm font-bold text-ink dark:text-ink-dark leading-tight">
                    Bằng PDF
                  </div>
                  <div className="text-[11px] text-muted dark:text-muted-dark mt-1">
                    Có chữ ký số
                  </div>
                </div>
              </div>

              {isFinalExamLocked ? (
                <div className="space-y-3">
                  <div className="p-3.5 rounded-xl bg-brand-soft dark:bg-brand-soft-dark border border-brand text-xs text-brand-strong dark:text-brand-bright font-semibold flex items-center justify-between gap-2">
                    <span>
                      ✓ Bạn đã tốt nghiệp và được cấp bằng.
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      navigate(`/app/assessments/${resolvedFinalExamId}/results`)
                    }
                    className="w-full py-3 px-5 rounded-xl bg-canvas dark:bg-canvas-dark border border-brand text-xs sm:text-sm font-bold text-brand-hover dark:text-brand-bright cursor-pointer"
                  >
                    Xem lại Bảng điểm Kỳ thi Tốt nghiệp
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
                  className="w-full py-3 px-5 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs sm:text-sm font-bold cursor-pointer"
                >
                  Vào Phòng Thi Cuối Khóa (Có Camera Giám Sát)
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
                  className="pt-5 border-t border-line dark:border-line-dark space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-ink dark:text-ink-dark">
                      Gửi đánh giá chất lượng khóa học ({cohort.code})
                    </span>
                    <div className="flex items-center gap-1">
                      {[1, 2, 3, 4, 5].map((star) => (
                        <button
                          key={star}
                          type="button"
                          onClick={() => setReviewRating(star)}
                          className={`px-2 py-0.5 rounded text-xs tabular-nums font-bold cursor-pointer ${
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
                    className="w-full px-3 py-2 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark text-xs"
                  />
                  {reviewFeedbackMsg && (
                    <p className="text-xs font-semibold text-brand-hover dark:text-brand-bright">
                      {reviewFeedbackMsg}
                    </p>
                  )}
                  <button
                    type="submit"
                    disabled={isSubmittingReview || reviewComment.trim().length < 5}
                    className="px-4 py-2 rounded-lg bg-ink dark:bg-white/10 text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
                  >
                    {isSubmittingReview ? 'Đang gửi...' : 'Gửi đánh giá khóa học'}
                  </button>
                </form>
              )}
            </div>

            {primaryCert && (
              <div className="lg:col-span-6 rounded-xl bg-white dark:bg-surface-dark border-2 border-brand p-6 space-y-5">
                <div className="flex items-center gap-3.5">
                  <CompetencyVerifiedShield className="w-14 h-14 shrink-0" />
                  <div>
                    <div className="text-xs tabular-nums font-bold text-brand-hover dark:text-brand-bright">
                      CHỨNG CHỈ TỐT NGHIỆP ĐÃ CẤP
                    </div>
                    <h2 className="text-lg font-bold text-ink dark:text-ink-dark">
                      {primaryCert.courseTitle}
                    </h2>
                  </div>
                </div>

                <div className="flex items-stretch gap-3">
                  <div className="flex-1 p-4 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark">
                    <div className="text-2xl font-bold text-brand tabular-nums leading-none">
                      {primaryCert.finalScore}
                      <span className="text-sm text-muted dark:text-muted-dark font-semibold">/100</span>
                    </div>
                    <div className="text-xs font-semibold text-ink dark:text-ink-dark mt-1.5">
                      Xếp loại {getAcademicClassification(primaryCert.finalScore).vi}
                    </div>
                  </div>
                  <div className="flex-1 p-4 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark flex flex-col justify-center">
                    <div className="text-xs text-muted dark:text-muted-dark">Mã chứng chỉ</div>
                    <div className="text-sm font-bold text-ink dark:text-ink-dark mt-0.5 break-all">
                      {primaryCert.certificateCode}
                    </div>
                    <div className="inline-flex items-center gap-1 text-[11px] font-semibold text-brand mt-1.5">
                      <ShieldCheck className="w-3 h-3" /> Đã xác thực chữ ký số
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setStudentSidebarTab('CERTIFICATES_ORDERS');
                    navigate('/app/certificates');
                  }}
                  className="w-full py-3 px-5 rounded-xl bg-ink dark:bg-white text-white dark:text-ink text-xs sm:text-sm font-bold cursor-pointer"
                >
                  Mở Bằng Tốt Nghiệp Trong Góc Học Tập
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
