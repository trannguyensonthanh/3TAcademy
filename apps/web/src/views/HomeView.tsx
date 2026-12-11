import React from 'react';
import {
  Search,
  ArrowRight,
  Calendar,
  Clock,
  Users,
  MessageSquareText,
  Sparkles,
  BookOpenCheck,
  Video,
  Award,
  Cpu,
  Cloud,
  Database,
} from 'lucide-react';
import { useAcademy } from '../context/AcademyContext';
import { CourseCategoryItem } from '../types/domain';
import { formatVnd, formatScheduleSlots } from '../utils/academyLogic';
import { AvatarWithFallback } from '../components/BotanicalStickers';
import { Button, Container, IconTile, CoverArt } from '../components/ui';

function resolveCategoryIcon(cat: CourseCategoryItem) {
  const key = (cat.iconName || cat.slug || cat.name || '').toLowerCase();
  if (key.includes('ai') || key.includes('rag') || key.includes('trí tuệ')) return Cpu;
  if (
    key.includes('cloud') ||
    key.includes('swe') ||
    key.includes('backend') ||
    key.includes('hệ thống') ||
    key.includes('phan-mem') ||
    key.includes('phần mềm')
  ) {
    return Cloud;
  }
  return Database;
}

// Luồng học rút gọn 3 bước — giúp người mới hiểu ngay phải làm gì.
const HOW_IT_WORKS = [
  {
    icon: BookOpenCheck,
    step: '01',
    title: 'Chọn khóa & ghi danh',
    desc: 'Chọn lộ trình hợp mục tiêu, đăng ký đợt khai giảng gần nhất.',
  },
  {
    icon: Video,
    step: '02',
    title: 'Học trực tiếp + làm đồ án',
    desc: 'Lớp tối hằng tuần cùng giảng viên, trợ giảng AI hỗ trợ 24/7.',
  },
  {
    icon: Award,
    step: '03',
    title: 'Tốt nghiệp có CV',
    desc: 'Thi cuối khóa, nhận chứng chỉ và đồ án thật đưa vào hồ sơ.',
  },
];

const WHY_CHOOSE_ACADEMY = [
  { icon: Users, title: 'Học trực tiếp theo lớp', desc: 'Lịch tối cố định, trao đổi trực tiếp với thầy cô.' },
  { icon: Clock, title: 'Không sợ lỡ bài', desc: 'Trợ giảng AI dẫn tới đúng phút video bạn cần xem.' },
  { icon: BookOpenCheck, title: 'Làm đồ án thật', desc: 'Bài tập mỗi buổi, đồ án được sửa từng dòng code.' },
  { icon: Award, title: 'Tốt nghiệp có việc', desc: 'Đồ án vào CV + luyện phỏng vấn 1-1 trước khi ứng tuyển.' },
];

export const HomeView: React.FC = () => {
  const {
    catalogSummary: summary,
    courses,
    categories,
    cohorts,
    navigate,
    searchQueryGlobal,
    setSearchQueryGlobal,
  } = useAcademy();

  const instructors = summary?.instructors ?? [];

  const handleHeroSearch = (e: React.FormEvent) => {
    e.preventDefault();
    navigate('/courses');
  };

  const publishedCount =
    summary?.stats?.publishedCoursesCount ?? summary?.publishedCoursesCount ?? courses.length;
  const activeCohortsVal =
    summary?.stats?.openingOrActiveCohortsCount ??
    summary?.activeCohortsCount ??
    cohorts.filter((c) => c.status === 'OPENING' || c.status === 'ONGOING').length;
  const avgRatingVal = summary?.stats?.averageRating ?? summary?.ratingAvg ?? 0;
  const sessionsCountVal = summary?.stats?.sessionsPerCourse ?? summary?.sessionsPerCourse ?? 6;

  const heroStats = [
    { value: String(publishedCount), label: 'Lộ trình đào tạo' },
    { value: String(activeCohortsVal), label: 'Đợt đang tuyển sinh' },
    { value: avgRatingVal > 0 ? `${avgRatingVal}/5` : '24/7', label: avgRatingVal > 0 ? 'Đánh giá học viên' : 'Trợ giảng AI' },
    { value: String(sessionsCountVal).padStart(2, '0'), label: 'Buổi học trực tiếp' },
  ];

  return (
    <div className="pb-24">
      {/* 1. HERO — một hành động chính: tìm/chọn khóa học */}
      <section className="border-b border-line dark:border-line-dark bg-gradient-to-b from-brand-soft/40 to-transparent dark:from-brand-soft-dark/30">
        <Container width="default" className="pt-14 md:pt-20 pb-14 text-center">
          <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright text-xs font-semibold mb-5">
            <Sparkles className="w-3.5 h-3.5" />
            <span>Học theo đợt khai giảng</span>
          </div>

          <h1
            className="text-3xl sm:text-5xl font-bold tracking-tight text-ink dark:text-ink-dark leading-[1.1] max-w-3xl mx-auto"
            style={{ textWrap: 'balance' }}
          >
            Làm chủ kỹ năng công nghệ, có đồ án thật trong CV
          </h1>

          <p className="mt-4 text-base sm:text-lg text-muted dark:text-muted-dark max-w-xl mx-auto">
            Học trực tiếp cùng chuyên gia, làm dự án thực tế, luôn có trợ giảng AI đồng hành.
          </p>

          {/* Thanh tìm kiếm — hành động chính */}
          <form onSubmit={handleHeroSearch} className="mt-7 max-w-xl mx-auto">
            <label htmlFor="hero-course-search" className="sr-only">
              Tìm khóa học hoặc kỹ năng
            </label>
            <div className="flex items-center gap-2 p-2 rounded-2xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-raised focus-within:border-brand transition-colors">
              <Search className="w-5 h-5 text-brand shrink-0 ml-2" />
              <input
                id="hero-course-search"
                type="text"
                value={searchQueryGlobal}
                onChange={(e) => setSearchQueryGlobal(e.target.value)}
                placeholder="Bạn muốn học gì? Python, SQL, Trợ lý AI, Backend..."
                className="flex-1 min-w-0 bg-transparent text-sm text-ink dark:text-ink-dark placeholder:text-faint focus:outline-none"
              />
              <Button type="submit" className="shrink-0">
                Tìm
              </Button>
            </div>
          </form>

          <div className="mt-4 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-sm">
            <button
              type="button"
              onClick={() => navigate('/advisor')}
              className="inline-flex items-center gap-1.5 font-semibold text-brand-hover dark:text-brand-bright hover:underline cursor-pointer"
            >
              <MessageSquareText className="w-4 h-4" />
              <span>Chưa biết học gì? Để AI tư vấn</span>
            </button>
            <button
              type="button"
              onClick={() => navigate('/courses')}
              className="inline-flex items-center gap-1.5 font-semibold text-muted dark:text-muted-dark hover:text-ink dark:hover:text-ink-dark cursor-pointer"
            >
              <span>Xem tất cả khóa học</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>

          {/* Chỉ số gọn */}
          <div className="mt-10 grid grid-cols-2 sm:grid-cols-4 gap-3 max-w-2xl mx-auto">
            {heroStats.map((s) => (
              <div key={s.label} className="text-center">
                <div className="text-2xl sm:text-3xl tabular-nums font-bold text-ink dark:text-ink-dark ">
                  {s.value}
                </div>
                <div className="text-xs text-muted dark:text-muted-dark mt-0.5">{s.label}</div>
              </div>
            ))}
          </div>
        </Container>
      </section>

      {/* 2. HỌC NHƯ THẾ NÀO — luồng 3 bước cho người mới */}
      <Container width="default" className="pt-14">
        <div className="text-center max-w-xl mx-auto mb-8">
          <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-ink dark:text-ink-dark">
            Học tại 3T chỉ 3 bước
          </h2>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {HOW_IT_WORKS.map((s, i) => {
            const Icon = s.icon;
            return (
              <div key={s.step} className="relative flex items-start gap-4 p-5">
                <IconTile tone="brand" size="lg">
                  <Icon className="w-6 h-6" />
                </IconTile>
                <div className="space-y-1">
                  <div className="text-xs tabular-nums font-bold text-brand dark:text-brand-bright">
                    BƯỚC {s.step}
                  </div>
                  <h3 className="text-base font-bold text-ink dark:text-ink-dark">{s.title}</h3>
                  <p className="text-sm text-muted dark:text-muted-dark leading-relaxed">{s.desc}</p>
                </div>
                {i < HOW_IT_WORKS.length - 1 && (
                  <ArrowRight className="hidden md:block absolute -right-3.5 top-7 w-5 h-5 text-line-strong dark:text-line-strong-dark" />
                )}
              </div>
            );
          })}
        </div>
      </Container>

      {/* 3. KHÓA HỌC ĐANG MỞ */}
      <Container width="default" className="pt-16">
        <div className="flex items-end justify-between gap-4 mb-6">
          <div>
            <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-ink dark:text-ink-dark">
              Khóa học đang mở đăng ký
            </h2>
            <p className="text-sm text-muted dark:text-muted-dark mt-1">
              Lịch khai giảng trực tiếp hằng tuần, sĩ số giới hạn.
            </p>
          </div>
          <button
            type="button"
            onClick={() => navigate('/courses')}
            className="hidden sm:inline-flex items-center gap-1.5 text-sm font-semibold text-brand-hover dark:text-brand-bright hover:underline whitespace-nowrap cursor-pointer shrink-0"
          >
            <span>Tất cả {courses.length} khóa</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {courses.map((course) => {
            const embeddedCohorts = course.cohorts;
            const courseCohorts =
              embeddedCohorts && embeddedCohorts.length > 0
                ? embeddedCohorts
                : cohorts.filter((c) => c.courseId === course.id);
            const activeCohorts = courseCohorts.filter(
              (c) => c.status === 'OPENING' || c.status === 'ONGOING'
            );
            const cohort =
              activeCohorts.find((c) => c.status === 'OPENING') ??
              activeCohorts[0] ??
              courseCohorts[0];
            if (!cohort) return null;

            return (
              <article
                key={course.id}
                onClick={() => navigate(`/courses/${course.slug}?cohort=${cohort.code}`)}
                className="group rounded-2xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card hover:shadow-raised hover:border-brand overflow-hidden flex flex-col cursor-pointer transition-all"
              >
                <div className="relative">
                  <CoverArt
                    seed={`${course.category} ${course.title}`}
                    rounded="rounded-none"
                    className="h-32 w-full"
                    iconClassName="w-24 h-24"
                  />
                  <span className="absolute top-3 left-3 px-2.5 py-1 rounded-md bg-black/25 backdrop-blur text-[11px] font-semibold text-white">
                    {course.category}
                  </span>
                  <span className="absolute top-3 right-3 px-2.5 py-1 rounded-md bg-white/90 dark:bg-surface-dark/90 text-[11px] font-bold text-ink dark:text-ink-dark">
                    Lv.{course.difficultyLevel}/5
                  </span>
                </div>

                <div className="p-5 flex flex-col flex-1">
                <h3 className="text-base font-bold text-ink dark:text-ink-dark leading-snug group-hover:text-brand-hover dark:group-hover:text-brand-bright transition-colors">
                  {course.title}
                </h3>

                <p className="mt-2 text-sm text-muted dark:text-muted-dark leading-relaxed line-clamp-2">
                  {course.shortDescription}
                </p>

                <div className="mt-4 pt-4 space-y-2 text-xs text-muted dark:text-muted-dark border-t border-line dark:border-line-dark">
                  <div className="flex items-center gap-2">
                    <Calendar className="w-3.5 h-3.5 text-brand shrink-0" />
                    <span>
                      Khai giảng{' '}
                      <strong className="tabular-nums text-ink dark:text-ink-dark">
                        {cohort.startDate}
                      </strong>
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <Clock className="w-3.5 h-3.5 text-brand shrink-0" />
                    <span className="truncate">{formatScheduleSlots(cohort.scheduleSlots)}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <Users className="w-3.5 h-3.5 text-brand shrink-0" />
                    <span className="tabular-nums">{cohort.enrolledCount} học viên đã đăng ký</span>
                  </div>
                </div>

                <div className="mt-4 pt-4 border-t border-line dark:border-line-dark flex items-center justify-between gap-3">
                  <div>
                    <div className="text-[11px] text-muted dark:text-muted-dark">Học phí</div>
                    <div className="text-base tabular-nums font-bold text-ink dark:text-ink-dark">
                      {formatVnd(cohort.tuitionVnd)}
                    </div>
                  </div>
                  <span className="inline-flex items-center gap-1 text-sm font-semibold text-brand-hover dark:text-brand-bright">
                    Chi tiết
                    <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
                  </span>
                </div>
                </div>
              </article>
            );
          })}
        </div>
      </Container>

      {/* 4. TẠI SAO 3T — tile ngắn gọn */}
      <Container width="default" className="pt-16">
        <div className="text-center max-w-xl mx-auto mb-8">
          <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-ink dark:text-ink-dark">
            Vì sao học viên chọn 3T Academy
          </h2>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {WHY_CHOOSE_ACADEMY.map((item) => {
            const Icon = item.icon;
            return (
              <div
                key={item.title}
                className="rounded-2xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-5 space-y-3"
              >
                <IconTile tone="brand" size="md">
                  <Icon className="w-5 h-5" />
                </IconTile>
                <h3 className="text-base font-bold text-ink dark:text-ink-dark leading-snug">
                  {item.title}
                </h3>
                <p className="text-sm text-muted dark:text-muted-dark leading-relaxed">{item.desc}</p>
              </div>
            );
          })}
        </div>
      </Container>

      {/* 5. GIẢNG VIÊN */}
      {instructors.length > 0 && (
        <Container width="default" className="pt-16">
          <div className="text-center max-w-xl mx-auto mb-8">
            <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-ink dark:text-ink-dark">
              Đội ngũ giảng viên
            </h2>
            <p className="text-sm text-muted dark:text-muted-dark mt-1">
              Chuyên gia đang trực tiếp xây dựng sản phẩm tại doanh nghiệp.
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {instructors.slice(0, 4).map((expert) => (
              <div
                key={expert.id}
                className="rounded-2xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-5 text-center space-y-2"
              >
                <AvatarWithFallback
                  src={expert.avatarUrl}
                  name={expert.fullName}
                  className="w-16 h-16 rounded-full mx-auto"
                />
                <div className="text-base font-bold text-ink dark:text-ink-dark">{expert.fullName}</div>
                <div className="text-xs font-semibold text-brand-hover dark:text-brand-bright">
                  {expert.headline}
                </div>
                <div className="text-xs text-muted dark:text-muted-dark">
                  {expert.yearsOfExperience}+ năm kinh nghiệm
                </div>
              </div>
            ))}
          </div>
        </Container>
      )}

      {/* 6. CTA CUỐI */}
      <Container width="default" className="pt-16">
        <div className="rounded-3xl bg-brand p-8 sm:p-12 text-center">
          <h2 className="text-2xl sm:text-3xl font-bold text-white tracking-tight">
            Sẵn sàng bắt đầu lộ trình của bạn?
          </h2>
          <p className="mt-2 text-sm sm:text-base text-white/90 max-w-lg mx-auto">
            Chọn một khóa học, hoặc để AI gợi ý lộ trình.
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => navigate('/courses')}
              className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-white text-brand-strong text-sm font-bold hover:bg-brand-soft transition-colors cursor-pointer"
            >
              <span>Xem khóa học</span>
              <ArrowRight className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => navigate('/advisor')}
              className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-brand-hover text-white text-sm font-bold hover:bg-brand-strong transition-colors cursor-pointer"
            >
              <MessageSquareText className="w-4 h-4" />
              <span>Nhờ AI tư vấn</span>
            </button>
          </div>
        </div>
      </Container>

      {/* Danh mục nhanh */}
      {categories.length > 0 && (
        <Container width="default" className="pt-10 flex flex-wrap items-center justify-center gap-2">
          {categories.map((cat) => {
            const CatIcon = resolveCategoryIcon(cat);
            return (
              <button
                key={String(cat.id)}
                type="button"
                onClick={() => {
                  const isAll =
                    String(cat.id).toLowerCase() === 'all' ||
                    (cat.slug || '').toLowerCase() === 'all';
                  setSearchQueryGlobal(isAll ? '' : cat.name);
                  navigate('/courses');
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white dark:bg-surface-dark border border-line dark:border-line-dark hover:border-brand text-xs font-medium text-muted dark:text-muted-dark hover:text-brand-strong dark:hover:text-brand-bright transition-colors cursor-pointer"
              >
                <CatIcon className="w-3.5 h-3.5 text-brand" />
                <span>{cat.name}</span>
              </button>
            );
          })}
        </Container>
      )}
    </div>
  );
};
