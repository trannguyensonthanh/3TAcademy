import React, { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import rehypeSanitize from 'rehype-sanitize';
import {
  Calendar,
  Clock,
  Users,
  AlertTriangle,
  CheckCircle2,
  ArrowLeft,
  ShieldCheck,
  Lock,
  LogIn,
} from 'lucide-react';
import { useAcademy } from '../context/AcademyContext';
import {
  formatVnd,
  checkCohortScheduleConflict,
  findOverlappingSlotPair,
  formatScheduleSlots,
  getDayOfWeekLabel,
} from '../utils/academyLogic';
import { AvatarWithFallback } from '../components/BotanicalStickers';
import { CoverArt } from '../components/ui';
import { useAsyncData } from '../hooks/useAsyncData';
import { catalogApi } from '../services/catalog.api';
import { learningApi } from '../services/learning.api';

const DIFFICULTY_TEXT: Record<number, string> = {
  1: 'Nhập môn',
  2: 'Cơ bản',
  3: 'Trung cấp',
  4: 'Nâng cao',
  5: 'Chuyên sâu',
};

function normalizeCourseMarkdown(rawMd?: string): string {
  if (!rawMd) return '';
  return rawMd
    .replace(/\r\n/g, '\n')
    .replace(/(###[^\n]+)\n([^\n])/g, '$1\n\n$2')
    .replace(/\s+-\s+\*\*/g, '\n- **')
    .trim();
}

export const CourseDetailView: React.FC<{ slug: string }> = ({ slug }) => {
  const { courses, cohorts, enrolledCohortIds, navigate, role } = useAcademy();

  const cleanSlug = slug.split('?')[0];
  const requestedCohortCode = React.useMemo(() => {
    const queryPart = slug.split('?')[1] || '';
    const params = new URLSearchParams(queryPart);
    return params.get('cohort') || '';
  }, [slug]);

  const { data: detailData, isLoading: isLoadingDetail } = useAsyncData(
    () => catalogApi.getCourseBySlug(cleanSlug),
    [cleanSlug]
  );

  React.useEffect(() => {
    if (!cleanSlug) return;
    void learningApi
      .trackLearnerInteraction({
        interactionType: 'COURSE_VIEW',
        courseIdOrSlug: cleanSlug,
      })
      .catch(() => undefined);
  }, [cleanSlug]);

  const matchedContextCourse = courses.find((c) => c.slug === cleanSlug);
  const course = detailData?.course
    ? {
        ...detailData.course,
        syllabusTemplate:
          detailData.syllabusTemplate?.modules ?? detailData.course.syllabusTemplate ?? [],
      }
    : matchedContextCourse;

  const courseCohorts = React.useMemo(() => {
    if (!course) return [];
    const raw =
      detailData?.cohorts && detailData.cohorts.length > 0
        ? detailData.cohorts
        : cohorts.filter((c) => c.courseId === course.id);
    return [...raw].sort((a, b) => {
      const order = (s: string) =>
        s === 'OPENING' ? 1 : s === 'ONGOING' ? 2 : s === 'DRAFT' ? 3 : 4;
      return order(a.status) - order(b.status);
    });
  }, [detailData?.cohorts, cohorts, course]);

  const [selectedCohortId, setSelectedCohortId] = useState<string>(
    courseCohorts[0]?.id ?? ''
  );

  React.useEffect(() => {
    if (courseCohorts.length === 0) return;
    if (requestedCohortCode) {
      const matchedByCode = courseCohorts.find(
        (c) => c.code.toLowerCase() === requestedCohortCode.toLowerCase()
      );
      if (matchedByCode && String(matchedByCode.id) !== String(selectedCohortId)) {
        setSelectedCohortId(matchedByCode.id);
        return;
      }
    }
    if (!courseCohorts.some((c) => String(c.id) === String(selectedCohortId))) {
      const preferred =
        courseCohorts.find((c) => c.status === 'OPENING') ??
        courseCohorts.find((c) => c.status === 'ONGOING') ??
        courseCohorts[0];
      if (preferred) {
        setSelectedCohortId(preferred.id);
      }
    }
  }, [courseCohorts, selectedCohortId, requestedCohortCode]);

  if (!course) {
    return (
      <div className="max-w-xl mx-auto px-6 py-20 text-center space-y-4">
        {isLoadingDetail ? (
          <>
            <div className="w-8 h-8 rounded-full border-2 border-brand border-t-transparent animate-spin mx-auto" />
            <p className="text-sm font-semibold text-ink dark:text-ink-dark">
              Đang tải thông tin khóa học...
            </p>
          </>
        ) : (
          <>
            <AlertTriangle className="w-10 h-10 text-amber-500 mx-auto" />
            <h1 className="text-xl font-bold text-ink dark:text-ink-dark">
              Không tìm thấy khóa học ({cleanSlug})
            </h1>
            <p className="text-sm text-muted dark:text-muted-dark">
              Đường dẫn khóa học không tồn tại hoặc khóa học chưa được xuất bản.
            </p>
            <button
              type="button"
              onClick={() => navigate('/courses')}
              className="px-5 py-2.5 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs font-semibold cursor-pointer"
            >
              Quay lại Danh mục Khóa học
            </button>
          </>
        )}
      </div>
    );
  }

  const selectedCohort =
    courseCohorts.find((c) => String(c.id) === String(selectedCohortId)) ??
    courseCohorts.find((c) => c.status === 'OPENING') ??
    courseCohorts[0] ?? {
      id: '',
      courseId: course.id,
      instructorId: '',
      code: 'CHUA-MO-LOP',
      name: 'Chưa có đợt khai giảng đang mở',
      curriculumVersion: 'v2026',
      tuitionVnd: 10000,
      enrolledCount: 0,
      maxSeats: 35,
      enrollmentOpenAt: '',
      startDate: '',
      endDate: '',
      scheduleSlots: [],
      status: 'CLOSED' as const,
      staff: [],
    };

  const enrolledCohorts = cohorts.filter((c) => enrolledCohortIds.includes(c.id));
  const conflictingCohort = checkCohortScheduleConflict(selectedCohort, enrolledCohorts);
  const overlappingSlotPair = conflictingCohort
    ? findOverlappingSlotPair(selectedCohort, conflictingCohort)
    : null;
  const isAlreadyEnrolled = enrolledCohortIds.includes(selectedCohort.id);

  const prerequisites = course.skills.filter((s) => s.type === 'PREREQUISITE');
  const outcomes = course.skills.filter((s) => s.type === 'LEARNING_OUTCOME');
  const formattedDescriptionMd = normalizeCourseMarkdown(course.descriptionMd);

  return (
    <div className="max-w-[1200px] mx-auto px-6 py-10 space-y-8">
      {/* Breadcrumb Back */}
      <div>
        <button
          type="button"
          onClick={() => navigate('/courses')}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted dark:text-muted-dark hover:text-ink dark:hover:text-white cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4 text-brand" />
          <span>Quay lại Danh mục Khóa học</span>
        </button>
      </div>

      {/* 12-Column Layout: 8-Col Main Content + 4-Col Sticky Enrollment Card */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* 8-Column Main Content */}
        <div className="lg:col-span-8 space-y-8">
          {/* Course Header & Overview */}
          <div className="rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-6 space-y-4">
            <CoverArt
              seed={`${course.category} ${course.title}`}
              rounded="rounded-t-xl"
              className="h-40 -mx-6 -mt-6 mb-1 w-[calc(100%+3rem)]"
              iconClassName="w-32 h-32"
            />
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted dark:text-muted-dark">
              <span className="font-semibold text-brand-hover dark:text-brand-bright">
                {course.category}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Trình độ {DIFFICULTY_TEXT[course.difficultyLevel] ?? `${course.difficultyLevel}/5`}
              </span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">
                Đánh giá {course.ratingAvg}/5 ({course.reviewCount} học viên)
              </span>
            </div>

            <h1
              className="text-2xl sm:text-3xl font-bold tracking-tight text-ink dark:text-ink-dark leading-snug"
              style={{ textWrap: 'balance' }}
            >
              {course.title}
            </h1>

            <div className="pt-1 space-y-3 text-[15px] text-prose dark:text-line-strong leading-7">
              <ReactMarkdown
                rehypePlugins={[rehypeSanitize]}
                components={{
                  h1: ({ children }) => (
                    <h2 className="text-lg font-bold text-ink dark:text-ink-dark pt-2">
                      {children}
                    </h2>
                  ),
                  h2: ({ children }) => (
                    <h2 className="text-base font-bold text-ink dark:text-ink-dark pt-2">
                      {children}
                    </h2>
                  ),
                  h3: ({ children }) => (
                    <h3 className="text-base font-bold text-ink dark:text-ink-dark pt-1">
                      {children}
                    </h3>
                  ),
                  p: ({ children }) => (
                    <p className="text-[15px] leading-7 text-prose dark:text-line-strong">
                      {children}
                    </p>
                  ),
                  ul: ({ children }) => (
                    <ul className="space-y-2.5 pl-5 list-disc marker:text-brand">
                      {children}
                    </ul>
                  ),
                  ol: ({ children }) => (
                    <ol className="space-y-2.5 pl-5 list-decimal marker:text-brand marker:font-semibold">
                      {children}
                    </ol>
                  ),
                  li: ({ children }) => (
                    <li className="text-[15px] leading-7 text-prose dark:text-line-strong pl-1">
                      {children}
                    </li>
                  ),
                  strong: ({ children }) => (
                    <strong className="font-semibold text-ink dark:text-ink-dark">
                      {children}
                    </strong>
                  ),
                  code: ({ children }) => (
                    <code className="px-1.5 py-0.5 rounded bg-mist dark:bg-slate-deep font-mono text-[13px] text-brand-teal dark:text-brand-bright">
                      {children}
                    </code>
                  ),
                }}
              >
                {formattedDescriptionMd}
              </ReactMarkdown>
            </div>

            {/* Prerequisite vs Learning Outcome Skill Lists */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 pt-5 border-t border-line dark:border-line-dark">
              <div className="space-y-2.5">
                <div className="text-xs font-semibold text-ink dark:text-ink-dark">
                  Kiến thức cần có trước khi học
                </div>
                {prerequisites.length === 0 ? (
                  <p className="text-sm text-muted dark:text-muted-dark">
                    Không yêu cầu kinh nghiệm trước
                  </p>
                ) : (
                  <ul className="space-y-1.5 text-sm text-prose dark:text-line-strong">
                    {prerequisites.map((sk) => (
                      <li key={sk.code} className="flex items-start gap-2">
                        <CheckCircle2 className="w-4 h-4 text-brand shrink-0 mt-0.5" />
                        <span>{sk.name}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="space-y-2.5">
                <div className="text-xs font-semibold text-brand-strong dark:text-brand-bright">
                  Kỹ năng đạt được sau khóa học
                </div>
                <ul className="space-y-1.5 text-sm text-prose dark:text-line-strong">
                  {outcomes.map((sk) => (
                    <li key={sk.code} className="flex items-start gap-2">
                      <CheckCircle2 className="w-4 h-4 text-brand shrink-0 mt-0.5" />
                      <span>{sk.name}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>

          {/* Cohort Selection Cards (So sánh các đợt học) */}
          <div className="space-y-4">
            <div className="space-y-1">
              <h2 className="text-xl font-bold text-ink dark:text-ink-dark">
                Chọn đợt khai giảng phù hợp
              </h2>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {courseCohorts.map((ch) => {
                const isSelected = ch.id === selectedCohort.id;
                return (
                  <button
                    key={ch.id}
                    type="button"
                    onClick={() => setSelectedCohortId(ch.id)}
                    className={`text-left rounded-xl p-5 border transition-all cursor-pointer flex flex-col justify-between space-y-4 ${
                      isSelected
                        ? 'bg-white dark:bg-surface-dark border-2 border-brand shadow-card'
                        : 'bg-white/70 dark:bg-surface-dark/70 border-line dark:border-line-dark hover:border-brand/60'
                    }`}
                  >
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="tabular-nums font-bold text-sm text-brand-hover dark:text-brand-bright">
                          {ch.code}
                        </span>
                        <span
                          className={`text-xs font-semibold ${
                            ch.status === 'COMPLETED' ||
                            ch.status === 'CLOSED' ||
                            ch.status === 'ARCHIVED'
                              ? 'text-faint dark:text-muted-dark'
                              : 'text-brand-strong dark:text-brand-bright'
                          }`}
                        >
                          {ch.status === 'OPENING'
                            ? 'Đang mở đăng ký'
                            : ch.status === 'ONGOING'
                              ? 'Đang học'
                              : ch.status === 'COMPLETED'
                                ? 'Đã kết thúc'
                                : ch.status === 'DRAFT'
                                  ? 'Sắp mở đăng ký'
                                  : 'Đã đóng'}
                        </span>
                      </div>

                      <div className="text-sm font-bold text-ink dark:text-ink-dark">
                        {ch.name}
                      </div>

                      <div className="space-y-2 text-xs text-muted dark:text-muted-dark">
                        <div className="flex items-center gap-2">
                          <Calendar className="w-3.5 h-3.5 text-brand shrink-0" />
                          <span>
                            Khai giảng: <strong className="tabular-nums">{ch.startDate}</strong> — Kết thúc: <strong className="tabular-nums">{ch.endDate}</strong>
                          </span>
                        </div>
                        <div className="space-y-1.5">
                          <div className="flex items-center gap-2">
                            <Clock className="w-3.5 h-3.5 text-brand shrink-0" />
                            <span className="font-medium text-ink dark:text-ink-dark">
                              {formatScheduleSlots(ch.scheduleSlots)}
                            </span>
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <Users className="w-3.5 h-3.5 text-brand shrink-0" />
                          <span>Đã ghi danh: {ch.enrolledCount} học viên</span>
                        </div>
                      </div>
                    </div>

                    {/* Assigned Staff */}
                    <div className="pt-3 border-t border-line dark:border-line-dark space-y-2">
                      {ch.staff.map((st) => (
                        <div key={st.id} className="flex items-center gap-2">
                          <AvatarWithFallback
                            src={st.avatarUrl}
                            name={st.fullName}
                            className="w-6 h-6 rounded-full"
                          />
                          <span className="text-xs text-ink dark:text-ink-dark font-medium truncate">
                            {st.fullName}
                          </span>
                        </div>
                      ))}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Clean Syllabus Session List */}
          <div className="space-y-4">
            <h2 className="text-xl font-bold text-ink dark:text-ink-dark">
              Đề cương khóa học ({course.syllabusTemplate.length} buổi)
            </h2>

            <div className="rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card divide-y divide-line dark:divide-line-dark">
              {course.syllabusTemplate.map((item) => (
                <div
                  key={item.order}
                  className="flex items-start sm:items-center gap-3.5 px-5 py-4"
                >
                  <span className="tabular-nums text-xs font-bold text-brand-hover dark:text-brand-bright shrink-0  pt-0.5 sm:pt-0">
                    Buổi {item.order.toString().padStart(2, '0')}
                  </span>
                  <span className="text-sm sm:text-[15px] font-medium text-ink dark:text-ink-dark leading-relaxed">
                    {item.title}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* 4-Column Sticky Enrollment Card */}
        <aside className="lg:col-span-4 lg:sticky lg:top-24 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-6 space-y-5 shadow-card">
          <div className="pb-4 border-b border-line dark:border-line-dark space-y-1">
            <div className="text-xs text-muted dark:text-muted-dark">Đợt đang chọn</div>
            <div className="tabular-nums text-lg font-bold text-brand-hover dark:text-brand-bright">
              {selectedCohort.code}
            </div>
            <div className="text-xs font-medium text-ink dark:text-ink-dark">
              {selectedCohort.name}
            </div>
          </div>

          {/* Schedule Conflict Check Banner */}
          {conflictingCohort && !isAlreadyEnrolled && (
            <div className="rounded-lg bg-amber-500/10 border border-warning/40 p-3.5 space-y-1.5 text-xs">
              <div className="flex items-center gap-2 font-semibold text-amber-800 dark:text-amber-300">
                <AlertTriangle className="w-4 h-4 text-warning shrink-0" />
                <span>Cảnh báo trùng khung giờ học trong tuần</span>
              </div>
              <p className="text-amber-900/80 dark:text-amber-200/80 leading-relaxed">
                Lịch học{' '}
                <strong>
                  {formatScheduleSlots(selectedCohort.scheduleSlots)}
                </strong>{' '}
                {overlappingSlotPair ? (
                  <>
                    bị chồng lấn ca{' '}
                    <strong className="tabular-nums">
                      {getDayOfWeekLabel(overlappingSlotPair.targetSlot.dayOfWeek)} (
                      {overlappingSlotPair.targetSlot.startTime} -{' '}
                      {overlappingSlotPair.targetSlot.endTime})
                    </strong>{' '}
                  </>
                ) : (
                  'trùng lịch '
                )}
                với đợt <span className="font-mono font-semibold">{conflictingCohort.code}</span> bạn đang học. Cân nhắc chọn đợt khác.
              </p>
            </div>
          )}

          {isAlreadyEnrolled && (
            <div className="rounded-lg bg-brand-soft/70 dark:bg-brand-soft-dark border border-brand/40 p-3.5 flex items-center gap-2.5 text-xs text-brand-strong dark:text-brand-bright font-medium">
              <CheckCircle2 className="w-4 h-4 text-brand shrink-0" />
              <span>Bạn đã ghi danh đợt {selectedCohort.code}.</span>
            </div>
          )}

          <div className="space-y-2.5 text-xs text-muted dark:text-muted-dark">
            <div className="flex items-center justify-between">
              <span>Ngày khai giảng:</span>
              <span className="tabular-nums font-semibold text-ink dark:text-ink-dark">
                {selectedCohort.startDate}
              </span>
            </div>
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span>Lịch học trực tiếp:</span>
                <span className="font-medium text-right text-ink dark:text-ink-dark">
                  {formatScheduleSlots(selectedCohort.scheduleSlots)}
                </span>
              </div>
            </div>
            <div className="flex items-center justify-between">
              <span>Sĩ số đã ghi danh:</span>
              <span className="tabular-nums font-semibold text-ink dark:text-ink-dark">
                {selectedCohort.enrolledCount}
                {selectedCohort.maxSeats ? `/${selectedCohort.maxSeats}` : ''} học viên
              </span>
            </div>
          </div>

          <div className="pt-4 border-t border-line dark:border-line-dark space-y-4">
            <div className="flex items-baseline justify-between">
              <span className="text-xs font-medium text-muted dark:text-muted-dark">
                Học phí trọn khóa:
              </span>
              <span className="text-2xl tabular-nums font-bold text-ink dark:text-ink-dark">
                {formatVnd(selectedCohort.tuitionVnd)}
              </span>
            </div>

            {/* 1-Click Direct Enrollment Button - Requires STUDENT login */}
            {isAlreadyEnrolled && role === 'STUDENT' ? (
              <button
                type="button"
                onClick={() => navigate(`/app/cohorts/${selectedCohort.id}`)}
                className="w-full py-3 px-4 rounded-xl bg-brand hover:bg-brand-hover text-white text-sm font-semibold transition-colors cursor-pointer shadow-card"
              >
                Vào lớp học
              </button>
            ) : role === 'GUEST' ? (
              <div className="space-y-3">
                <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 p-3.5 space-y-1.5 text-xs text-amber-900 dark:text-amber-200">
                  <div className="flex items-center gap-2 font-bold text-amber-800 dark:text-amber-300">
                    <Lock className="w-4 h-4 text-warning shrink-0" />
                    <span>Yêu cầu đăng nhập để ghi danh</span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => navigate('/login')}
                  className="w-full py-3 px-4 rounded-xl bg-brand hover:bg-brand-hover text-white text-sm font-semibold transition-colors cursor-pointer flex items-center justify-center gap-2 shadow-card"
                >
                  <LogIn className="w-4 h-4" />
                  <span>Đăng nhập để ghi danh</span>
                </button>
              </div>
            ) : role !== 'STUDENT' ? (
              <div className="rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark p-3.5 text-xs text-muted dark:text-muted-dark text-center space-y-1">
                <div className="font-semibold text-ink dark:text-ink-dark">
                  Tài khoản {role === 'INSTRUCTOR' ? 'Giảng viên' : 'Quản trị viên'}
                </div>
                <p className="text-[11px]">
                  Tính năng ghi danh khóa học chỉ áp dụng cho tài khoản Học viên.
                </p>
              </div>
            ) : selectedCohort.status === 'CLOSED' ||
              selectedCohort.status === 'COMPLETED' ||
              selectedCohort.status === 'ARCHIVED' ? (
              <button
                type="button"
                disabled
                className="w-full py-3 px-4 rounded-xl bg-canvas dark:bg-surface-dark border border-line dark:border-line-dark text-muted dark:text-muted-dark text-sm font-semibold cursor-not-allowed whitespace-nowrap"
              >
                Đợt học đã kết thúc
              </button>
            ) : (
              <button
                type="button"
                onClick={() => navigate(`/checkout/${selectedCohort.code}`)}
                className="w-full py-3.5 px-4 rounded-xl bg-brand hover:bg-brand-hover text-white text-base font-bold transition-colors cursor-pointer whitespace-nowrap shadow-raised"
              >
                Ghi danh ngay
              </button>
            )}

            <div className="flex items-center gap-2 text-[11px] text-muted dark:text-muted-dark pt-1">
              <ShieldCheck className="w-4 h-4 text-brand shrink-0" />
              <span>Thanh toán qua VietQR, vào lớp ngay sau khi chuyển khoản.</span>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
};
