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
            <div className="w-8 h-8 rounded-full border-2 border-[#10B981] border-t-transparent animate-spin mx-auto" />
            <p className="text-sm font-semibold text-[#0F172A] dark:text-[#ECFDF5]">
              Đang tải thông tin khóa học...
            </p>
          </>
        ) : (
          <>
            <AlertTriangle className="w-10 h-10 text-amber-500 mx-auto" />
            <h1 className="text-xl font-bold text-[#0F172A] dark:text-[#ECFDF5]">
              Không tìm thấy khóa học ({cleanSlug})
            </h1>
            <p className="text-sm text-[#475569] dark:text-[#94A3B8]">
              Đường dẫn khóa học không tồn tại hoặc khóa học chưa được xuất bản.
            </p>
            <button
              type="button"
              onClick={() => navigate('/courses')}
              className="px-5 py-2.5 rounded-xl bg-[#10B981] hover:bg-[#059669] text-white text-xs font-semibold cursor-pointer"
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
    <div className="max-w-[1320px] mx-auto px-6 py-10 space-y-8">
      {/* Breadcrumb Back */}
      <div>
        <button
          type="button"
          onClick={() => navigate('/courses')}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-white cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4 text-[#10B981]" />
          <span>Quay lại Danh mục Khóa học</span>
        </button>
      </div>

      {/* 12-Column Layout: 8-Col Main Content + 4-Col Sticky Enrollment Card */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* 8-Column Main Content */}
        <div className="lg:col-span-8 space-y-8">
          {/* Course Header & Overview */}
          <div className="rounded-xl bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] p-6 space-y-4">
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#475569] dark:text-[#94A3B8]">
              <span className="font-semibold text-[#059669] dark:text-[#34D399]">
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
              className="text-2xl sm:text-3xl font-bold tracking-tight text-[#0F172A] dark:text-[#ECFDF5] leading-snug"
              style={{ textWrap: 'balance' }}
            >
              {course.title}
            </h1>

            <div className="pt-1 space-y-3 text-[15px] text-[#334155] dark:text-[#CBD5E1] leading-7">
              <ReactMarkdown
                rehypePlugins={[rehypeSanitize]}
                components={{
                  h1: ({ children }) => (
                    <h2 className="text-lg font-bold text-[#0F172A] dark:text-[#ECFDF5] pt-2">
                      {children}
                    </h2>
                  ),
                  h2: ({ children }) => (
                    <h2 className="text-base font-bold text-[#0F172A] dark:text-[#ECFDF5] pt-2">
                      {children}
                    </h2>
                  ),
                  h3: ({ children }) => (
                    <h3 className="text-base font-bold text-[#0F172A] dark:text-[#ECFDF5] pt-1">
                      {children}
                    </h3>
                  ),
                  p: ({ children }) => (
                    <p className="text-[15px] leading-7 text-[#334155] dark:text-[#CBD5E1]">
                      {children}
                    </p>
                  ),
                  ul: ({ children }) => (
                    <ul className="space-y-2.5 pl-5 list-disc marker:text-[#10B981]">
                      {children}
                    </ul>
                  ),
                  ol: ({ children }) => (
                    <ol className="space-y-2.5 pl-5 list-decimal marker:text-[#10B981] marker:font-semibold">
                      {children}
                    </ol>
                  ),
                  li: ({ children }) => (
                    <li className="text-[15px] leading-7 text-[#334155] dark:text-[#CBD5E1] pl-1">
                      {children}
                    </li>
                  ),
                  strong: ({ children }) => (
                    <strong className="font-semibold text-[#0F172A] dark:text-[#ECFDF5]">
                      {children}
                    </strong>
                  ),
                  code: ({ children }) => (
                    <code className="px-1.5 py-0.5 rounded bg-[#F1F5F9] dark:bg-[#1E293B] font-mono text-[13px] text-[#0F766E] dark:text-[#34D399]">
                      {children}
                    </code>
                  ),
                }}
              >
                {formattedDescriptionMd}
              </ReactMarkdown>
            </div>

            {/* Prerequisite vs Learning Outcome Skill Lists */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 pt-5 border-t border-[#E2ECE7] dark:border-[#1E2D24]">
              <div className="space-y-2.5">
                <div className="text-xs font-semibold text-[#0F172A] dark:text-[#ECFDF5]">
                  Kiến thức cần có trước khi học
                </div>
                {prerequisites.length === 0 ? (
                  <p className="text-sm text-[#475569] dark:text-[#94A3B8]">
                    Không yêu cầu kinh nghiệm trước
                  </p>
                ) : (
                  <ul className="space-y-1.5 text-sm text-[#334155] dark:text-[#CBD5E1]">
                    {prerequisites.map((sk) => (
                      <li key={sk.code} className="flex items-start gap-2">
                        <CheckCircle2 className="w-4 h-4 text-[#10B981] shrink-0 mt-0.5" />
                        <span>{sk.name}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="space-y-2.5">
                <div className="text-xs font-semibold text-[#065F46] dark:text-emerald-300">
                  Kỹ năng đạt được sau khóa học
                </div>
                <ul className="space-y-1.5 text-sm text-[#334155] dark:text-[#CBD5E1]">
                  {outcomes.map((sk) => (
                    <li key={sk.code} className="flex items-start gap-2">
                      <CheckCircle2 className="w-4 h-4 text-[#10B981] shrink-0 mt-0.5" />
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
              <h2 className="text-xl font-bold text-[#0F172A] dark:text-[#ECFDF5]">
                Chọn đợt khai giảng phù hợp
              </h2>
              <p className="text-xs text-[#475569] dark:text-[#94A3B8]">
                Mỗi lớp có lịch học cố định hàng tuần và giảng viên phụ trách riêng.
              </p>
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
                        ? 'bg-white dark:bg-[#111A15] border-2 border-[#10B981] shadow-sm'
                        : 'bg-white/70 dark:bg-[#111A15]/70 border-[#E2ECE7] dark:border-[#1E2D24] hover:border-[#10B981]/60'
                    }`}
                  >
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-bold text-sm text-[#059669] dark:text-[#34D399]">
                          {ch.code}
                        </span>
                        <span
                          className={`text-xs font-semibold ${
                            ch.status === 'COMPLETED' ||
                            ch.status === 'CLOSED' ||
                            ch.status === 'ARCHIVED'
                              ? 'text-[#64748B] dark:text-[#94A3B8]'
                              : 'text-[#065F46] dark:text-emerald-300'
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

                      <div className="text-sm font-bold text-[#0F172A] dark:text-[#ECFDF5]">
                        {ch.name}
                      </div>

                      <div className="space-y-2 text-xs text-[#475569] dark:text-[#94A3B8]">
                        <div className="flex items-center gap-2">
                          <Calendar className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
                          <span>
                            Khai giảng: <strong className="font-mono">{ch.startDate}</strong> — Kết thúc: <strong className="font-mono">{ch.endDate}</strong>
                          </span>
                        </div>
                        <div className="space-y-1.5">
                          <div className="flex items-center gap-2">
                            <Clock className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
                            <span className="font-medium text-[#0F172A] dark:text-[#ECFDF5]">
                              {formatScheduleSlots(ch.scheduleSlots)}
                            </span>
                          </div>
                          {ch.scheduleSlots && ch.scheduleSlots.length > 0 && (
                            <div className="flex flex-wrap items-center gap-1.5 pl-5">
                              {ch.scheduleSlots.map((slot, idx) => (
                                <span
                                  key={`${ch.id}-slot-${idx}`}
                                  className="px-2 py-0.5 rounded bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#10B981]/35 text-[11px] font-mono font-semibold text-[#065F46] dark:text-emerald-300"
                                >
                                  {getDayOfWeekLabel(slot.dayOfWeek)}: {slot.startTime} - {slot.endTime}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <Users className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
                          <span>Đã ghi danh: {ch.enrolledCount} học viên</span>
                        </div>
                      </div>
                    </div>

                    {/* Assigned Staff */}
                    <div className="pt-3 border-t border-[#E2ECE7] dark:border-[#1E2D24] space-y-2">
                      {ch.staff.map((st) => (
                        <div key={st.id} className="flex items-center gap-2">
                          <AvatarWithFallback
                            src={st.avatarUrl}
                            name={st.fullName}
                            className="w-6 h-6 rounded-full"
                          />
                          <span className="text-xs text-[#0F172A] dark:text-[#ECFDF5] font-medium truncate">
                            {st.fullName}{' '}
                            <span className="text-[#475569] dark:text-[#94A3B8] font-normal">
                              (Giảng viên phụ trách)
                            </span>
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
            <h2 className="text-xl font-bold text-[#0F172A] dark:text-[#ECFDF5]">
              Đề cương khóa học ({course.syllabusTemplate.length} buổi)
            </h2>

            <div className="rounded-xl bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] divide-y divide-[#E2ECE7] dark:divide-[#1E2D24]">
              {course.syllabusTemplate.map((item) => (
                <div
                  key={item.order}
                  className="flex items-start sm:items-center gap-3.5 px-5 py-4"
                >
                  <span className="font-mono text-xs font-bold text-[#059669] dark:text-[#34D399] shrink-0 tabular-nums pt-0.5 sm:pt-0">
                    Buổi {item.order.toString().padStart(2, '0')}
                  </span>
                  <span className="text-sm sm:text-[15px] font-medium text-[#0F172A] dark:text-[#ECFDF5] leading-relaxed">
                    {item.title}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* 4-Column Sticky Enrollment Card */}
        <aside className="lg:col-span-4 lg:sticky lg:top-24 rounded-xl bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] p-6 space-y-5 shadow-xs">
          <div className="pb-4 border-b border-[#E2ECE7] dark:border-[#1E2D24] space-y-1">
            <div className="text-xs text-[#475569] dark:text-[#94A3B8]">
              Đợt học đang chọn ghi danh
            </div>
            <div className="font-mono text-lg font-bold text-[#059669] dark:text-[#34D399]">
              {selectedCohort.code}
            </div>
            <div className="text-xs font-medium text-[#0F172A] dark:text-[#ECFDF5]">
              {selectedCohort.name}
            </div>
          </div>

          {/* Schedule Conflict Check Banner */}
          {conflictingCohort && !isAlreadyEnrolled && (
            <div className="rounded-lg bg-amber-500/10 border border-[#F59E0B]/40 p-3.5 space-y-1.5 text-xs">
              <div className="flex items-center gap-2 font-semibold text-amber-800 dark:text-amber-300">
                <AlertTriangle className="w-4 h-4 text-[#F59E0B] shrink-0" />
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
                    <strong className="font-mono">
                      {getDayOfWeekLabel(overlappingSlotPair.targetSlot.dayOfWeek)} (
                      {overlappingSlotPair.targetSlot.startTime} -{' '}
                      {overlappingSlotPair.targetSlot.endTime})
                    </strong>{' '}
                  </>
                ) : (
                  'trùng lịch '
                )}
                với đợt <span className="font-mono font-semibold">{conflictingCohort.code}</span> mà bạn đang theo học. Bạn có thể chọn đợt khai giảng khác hoặc xem lại qua bản ghi bài giảng kèm Trợ giảng AI.
              </p>
            </div>
          )}

          {isAlreadyEnrolled && (
            <div className="rounded-lg bg-[#D1FAE5]/70 dark:bg-emerald-950/80 border border-[#10B981]/40 p-3.5 flex items-center gap-2.5 text-xs text-[#065F46] dark:text-emerald-300 font-medium">
              <CheckCircle2 className="w-4 h-4 text-[#10B981] shrink-0" />
              <span>Bạn đã là học viên chính thức của đợt {selectedCohort.code}.</span>
            </div>
          )}

          <div className="space-y-2.5 text-xs text-[#475569] dark:text-[#94A3B8]">
            <div className="flex items-center justify-between">
              <span>Ngày khai giảng:</span>
              <span className="font-mono font-semibold text-[#0F172A] dark:text-[#ECFDF5]">
                {selectedCohort.startDate}
              </span>
            </div>
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span>Lịch học trực tiếp:</span>
                <span className="font-medium text-right text-[#0F172A] dark:text-[#ECFDF5]">
                  {formatScheduleSlots(selectedCohort.scheduleSlots)}
                </span>
              </div>
              {selectedCohort.scheduleSlots && selectedCohort.scheduleSlots.length > 0 && (
                <div className="flex flex-wrap justify-end gap-1.5">
                  {selectedCohort.scheduleSlots.map((slot, idx) => (
                    <span
                      key={`aside-slot-${idx}`}
                      className="px-2 py-0.5 rounded bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#10B981]/35 text-[11px] font-mono font-semibold text-[#065F46] dark:text-emerald-300"
                    >
                      {getDayOfWeekLabel(slot.dayOfWeek)} ({slot.startTime} - {slot.endTime})
                    </span>
                  ))}
                </div>
              )}
            </div>
            <div className="flex items-center justify-between">
              <span>Sĩ số đã ghi danh:</span>
              <span className="font-mono font-semibold text-[#0F172A] dark:text-[#ECFDF5]">
                {selectedCohort.enrolledCount}
                {selectedCohort.maxSeats ? `/${selectedCohort.maxSeats}` : ''} học viên
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span>Giáo trình áp dụng:</span>
              <span className="font-mono font-semibold text-[#059669] dark:text-[#34D399]">
                Phiên bản {selectedCohort.curriculumVersion}
              </span>
            </div>
          </div>

          <div className="pt-4 border-t border-[#E2ECE7] dark:border-[#1E2D24] space-y-4">
            <div className="flex items-baseline justify-between">
              <span className="text-xs font-medium text-[#475569] dark:text-[#94A3B8]">
                Học phí trọn khóa:
              </span>
              <span className="text-2xl font-mono font-bold text-[#0F172A] dark:text-[#ECFDF5]">
                {formatVnd(selectedCohort.tuitionVnd)}
              </span>
            </div>

            {/* 1-Click Direct Enrollment Button - Requires STUDENT login */}
            {isAlreadyEnrolled && role === 'STUDENT' ? (
              <button
                type="button"
                onClick={() => navigate(`/app/cohorts/${selectedCohort.id}`)}
                className="w-full py-3 px-4 rounded-xl bg-[#10B981] hover:bg-[#059669] text-white text-sm font-semibold transition-colors cursor-pointer shadow-xs"
              >
                Vào Không Gian Lớp Học Ngay →
              </button>
            ) : role === 'GUEST' ? (
              <div className="space-y-3">
                <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 p-3.5 space-y-1.5 text-xs text-amber-900 dark:text-amber-200">
                  <div className="flex items-center gap-2 font-bold text-amber-800 dark:text-amber-300">
                    <Lock className="w-4 h-4 text-[#F59E0B] shrink-0" />
                    <span>Yêu cầu đăng nhập để ghi danh</span>
                  </div>
                  <p className="text-[11px] text-[#475569] dark:text-[#94A3B8] leading-relaxed">
                    Bạn hiện đang ở trạng thái Khách. Vui lòng đăng nhập hoặc tạo tài khoản học viên để bảo lưu chỗ và nhận thông tin thanh toán học phí.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => navigate('/login')}
                  className="w-full py-3 px-4 rounded-xl bg-[#10B981] hover:bg-[#059669] text-white text-sm font-semibold transition-colors cursor-pointer flex items-center justify-center gap-2 shadow-xs"
                >
                  <LogIn className="w-4 h-4" />
                  <span>Đăng nhập để ghi danh ({selectedCohort.code})</span>
                </button>
              </div>
            ) : role !== 'STUDENT' ? (
              <div className="rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] p-3.5 text-xs text-[#475569] dark:text-[#94A3B8] text-center space-y-1">
                <div className="font-semibold text-[#0F172A] dark:text-[#ECFDF5]">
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
                className="w-full py-3 px-4 rounded-xl bg-slate-200 dark:bg-slate-800 text-[#475569] dark:text-[#94A3B8] text-sm font-semibold cursor-not-allowed whitespace-nowrap"
              >
                Đợt học đã kết thúc ({selectedCohort.code})
              </button>
            ) : (
              <button
                type="button"
                onClick={() => navigate(`/checkout/${selectedCohort.code}`)}
                className="w-full py-3 px-4 rounded-xl bg-[#10B981] hover:bg-[#059669] text-white text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap shadow-xs"
              >
                Đăng ký Đợt học này ({selectedCohort.code})
              </button>
            )}

            <div className="flex items-center gap-2 text-[11px] text-[#475569] dark:text-[#94A3B8] pt-1">
              <ShieldCheck className="w-4 h-4 text-[#10B981] shrink-0" />
              <span>
                Thanh toán chuyển khoản tự động qua mã VietQR — kích hoạt lớp học chỉ sau vài giây.
              </span>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
};
