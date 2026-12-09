import React, { useState, useMemo } from 'react';
import {
  Search,
  RotateCcw,
  Calendar,
  Users,
  ArrowRight,
  Cpu,
  Cloud,
  Database,
} from 'lucide-react';
import { useAcademy } from '../context/AcademyContext';
import { CourseCategoryItem } from '../types/domain';
import { formatVnd, formatScheduleSlots } from '../utils/academyLogic';
import { EmptyStateBotanicalIllustration } from '../components/BotanicalStickers';
import { useAsyncData } from '../hooks/useAsyncData';
import { catalogApi } from '../services/catalog.api';
import { learningApi } from '../services/learning.api';
import { PersonalizedCourseRecommendationsSection } from '../components/PersonalizedCourseRecommendationsSection';

function getCategoryFallbackIcon(cat: CourseCategoryItem) {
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

const DIFFICULTY_LABELS: Record<
  number,
  { label: string; shortLabel: string; colorClass: string }
> = {
  1: { label: 'Nhập môn', shortLabel: 'Nhập môn', colorClass: 'text-[#059669] dark:text-[#34D399]' },
  2: { label: 'Cơ bản', shortLabel: 'Cơ bản', colorClass: 'text-[#059669] dark:text-[#34D399]' },
  3: { label: 'Trung cấp', shortLabel: 'Trung cấp', colorClass: 'text-[#D97706] dark:text-[#FBBF24]' },
  4: { label: 'Nâng cao', shortLabel: 'Nâng cao', colorClass: 'text-[#D97706] dark:text-[#FBBF24]' },
  5: { label: 'Chuyên sâu', shortLabel: 'Chuyên sâu', colorClass: 'text-[#DC2626] dark:text-[#F87171]' },
};

function isAllCategoryItem(cat: CourseCategoryItem): boolean {
  const id = String(cat.id ?? '').trim().toLowerCase();
  const slug = String(cat.slug ?? '').trim().toLowerCase();
  const name = String(cat.name ?? '').trim().toLowerCase();
  return (
    id === 'all' ||
    slug === 'all' ||
    name === 'tất cả lĩnh vực' ||
    name === 'tất cả chuyên ngành' ||
    name === 'tất cả khóa học'
  );
}

export const CoursesCatalogView: React.FC = () => {
  const {
    courses: contextCourses,
    categories: contextCategories,
    skills: contextSkills,
    cohorts,
    navigate,
    searchQueryGlobal,
    setSearchQueryGlobal,
    role,
  } = useAcademy();

  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [selectedDifficulty, setSelectedDifficulty] = useState<number | null>(null);
  const [selectedSkill, setSelectedSkill] = useState<string | null>(null);
  const [onlyOpeningCohorts, setOnlyOpeningCohorts] = useState<boolean>(true);
  const [sortBy, setSortBy] = useState<'POPULAR' | 'PRICE_ASC' | 'DIFFICULTY'>('POPULAR');

  const { data: apiCategories } = useAsyncData(() => catalogApi.getCategories(), []);
  const { data: apiAllCourses } = useAsyncData(() => catalogApi.getCourses(), []);
  const { data: apiSkills } = useAsyncData(() => catalogApi.getSkills(), []);

  const courses = apiAllCourses && apiAllCourses.length > 0 ? apiAllCourses : contextCourses;
  const rawCategoryList =
    apiCategories && apiCategories.length > 0 ? apiCategories : contextCategories;
  const targetSkillNames = useMemo(() => {
    const sourceSkills = apiSkills && apiSkills.length > 0 ? apiSkills : contextSkills;
    const fromDb = Array.from(new Set(sourceSkills.map((s) => s.name).filter(Boolean)));
    if (fromDb.length > 0) return fromDb.slice(0, 10);
    return Array.from(
      new Set(courses.flatMap((c) => c.skills.map((s) => s.name)).filter(Boolean))
    ).slice(0, 10);
  }, [apiSkills, contextSkills, courses]);

  const realCategories = useMemo(
    () => rawCategoryList.filter((cat) => !isAllCategoryItem(cat)),
    [rawCategoryList]
  );

  const getCourseCohorts = React.useCallback(
    (course: (typeof courses)[number]) => {
      const embeddedCohorts = course.cohorts;
      const list =
        embeddedCohorts && embeddedCohorts.length > 0
          ? embeddedCohorts
          : cohorts.filter((ch) => ch.courseId === course.id);
      return [...list].sort((a, b) => {
        const order = (s: string) =>
          s === 'OPENING' ? 1 : s === 'ONGOING' ? 2 : s === 'DRAFT' ? 3 : 4;
        return order(a.status) - order(b.status);
      });
    },
    [cohorts]
  );

  const courseMatchesOpeningFilter = React.useCallback(
    (course: (typeof courses)[number]) => {
      if (!onlyOpeningCohorts) return true;
      const courseCohorts = getCourseCohorts(course);
      return courseCohorts.some((ch) => ch.status === 'OPENING' || ch.status === 'ONGOING');
    },
    [onlyOpeningCohorts, getCourseCohorts]
  );

  const courseMatchesCategory = React.useCallback(
    (course: (typeof courses)[number], cat: CourseCategoryItem) => {
      if (
        course.categoryId !== undefined &&
        String(course.categoryId) === String(cat.id)
      ) {
        return true;
      }
      const courseCatLower = (course.category || '').trim().toLowerCase();
      const catNameLower = (cat.name || '').trim().toLowerCase();
      const catSlugLower = (cat.slug || '').trim().toLowerCase();
      return (
        courseCatLower === catNameLower ||
        (catSlugLower.length > 0 && courseCatLower === catSlugLower)
      );
    },
    []
  );

  const categoryCountsMap = useMemo(() => {
    const map = new Map<string, number>();
    const eligibleCourses = courses.filter(courseMatchesOpeningFilter);
    for (const cat of realCategories) {
      const count = eligibleCourses.filter((c) => courseMatchesCategory(c, cat)).length;
      map.set(String(cat.id), count);
    }
    return map;
  }, [courses, realCategories, courseMatchesOpeningFilter, courseMatchesCategory]);

  const totalCourseCount = useMemo(() => {
    return courses.filter(courseMatchesOpeningFilter).length;
  }, [courses, courseMatchesOpeningFilter]);

  const filteredCourses = useMemo(() => {
    const q = searchQueryGlobal.trim().toLowerCase();

    const list = courses.filter((course) => {
      if (selectedCategory !== 'ALL') {
        const matchedCat = realCategories.find(
          (c) =>
            c.slug === selectedCategory ||
            c.name === selectedCategory ||
            String(c.id) === selectedCategory
        );
        if (matchedCat) {
          if (!courseMatchesCategory(course, matchedCat)) return false;
        } else {
          const courseCatLower = (course.category || '').trim().toLowerCase();
          if (courseCatLower !== selectedCategory.trim().toLowerCase()) {
            return false;
          }
        }
      }
      if (selectedDifficulty !== null && course.difficultyLevel !== selectedDifficulty) {
        return false;
      }
      if (
        selectedSkill &&
        !course.skills.some((s) => s.name.toLowerCase().includes(selectedSkill.toLowerCase()))
      ) {
        return false;
      }
      if (!courseMatchesOpeningFilter(course)) {
        return false;
      }
      const courseCohorts = getCourseCohorts(course);
      if (q) {
        const matchTitle = course.title.toLowerCase().includes(q);
        const matchDesc = course.shortDescription.toLowerCase().includes(q);
        const matchCategory = (course.category || '').toLowerCase().includes(q);
        const matchSkill = course.skills.some((s) => s.name.toLowerCase().includes(q));
        const matchCohortCode = courseCohorts.some((ch) =>
          ch.code.toLowerCase().includes(q)
        );
        if (!matchTitle && !matchDesc && !matchCategory && !matchSkill && !matchCohortCode) {
          return false;
        }
      }
      return true;
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'DIFFICULTY') {
        return b.difficultyLevel - a.difficultyLevel;
      }
      if (sortBy === 'PRICE_ASC') {
        const cohortsA = getCourseCohorts(a).map((c) => c.tuitionVnd);
        const cohortsB = getCourseCohorts(b).map((c) => c.tuitionVnd);
        const minA = cohortsA.length > 0 ? Math.min(...cohortsA) : 0;
        const minB = cohortsB.length > 0 ? Math.min(...cohortsB) : 0;
        return minA - minB;
      }
      return (b.reviewCount ?? 0) - (a.reviewCount ?? 0);
    });
  }, [
    courses,
    realCategories,
    selectedCategory,
    selectedDifficulty,
    selectedSkill,
    searchQueryGlobal,
    sortBy,
    courseMatchesCategory,
    courseMatchesOpeningFilter,
    getCourseCohorts,
  ]);

  // Ghi nhận tự động từ khóa tìm kiếm & lọc kỹ năng cho Hệ thống Khuyến nghị Cá nhân hóa
  React.useEffect(() => {
    if (role !== 'STUDENT') return;
    const trimmed = searchQueryGlobal.trim();
    if (trimmed.length < 2) return;
    const timer = window.setTimeout(() => {
      void learningApi
        .trackLearnerInteraction({
          interactionType: 'SEARCH_QUERY',
          queryText: trimmed,
        })
        .catch(() => undefined);
    }, 700);
    return () => window.clearTimeout(timer);
  }, [searchQueryGlobal, role]);

  React.useEffect(() => {
    if (role !== 'STUDENT' || !selectedSkill) return;
    void learningApi
      .trackLearnerInteraction({
        interactionType: 'SKILL_FILTER',
        queryText: selectedSkill,
      })
      .catch(() => undefined);
  }, [selectedSkill, role]);

  const handleResetFilters = () => {
    setSelectedCategory('ALL');
    setSelectedDifficulty(null);
    setSelectedSkill(null);
    setOnlyOpeningCohorts(true);
    setSearchQueryGlobal('');
  };

  return (
    <div className="max-w-[1320px] mx-auto px-6 py-10">
      <div className="mb-8 space-y-2">
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#0F172A] dark:text-[#ECFDF5]">
          Khóa học &amp; Lịch khai giảng
        </h1>
        <p className="text-sm text-[#475569] dark:text-[#94A3B8]">
          Chọn lĩnh vực, trình độ và lịch học phù hợp với mục tiêu của bạn.
        </p>
      </div>

      <PersonalizedCourseRecommendationsSection variant="CATALOG_HERO" maxItems={3} />

      <div className="flex flex-col lg:flex-row gap-6 items-start">
        {/* Left Sidebar Filter (280px on desktop) */}
        <aside className="w-full lg:w-[280px] shrink-0 rounded-xl bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] p-5 space-y-6">
          <div className="flex items-center justify-between pb-3 border-b border-[#E2ECE7] dark:border-[#1E2D24]">
            <h2 className="text-sm font-bold text-[#0F172A] dark:text-[#ECFDF5]">
              Bộ lọc
            </h2>
            <button
              type="button"
              onClick={handleResetFilters}
              className="inline-flex items-center gap-1 text-xs font-medium text-[#059669] dark:text-[#34D399] hover:underline cursor-pointer whitespace-nowrap shrink-0"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Đặt lại</span>
            </button>
          </div>

          {/* Toggle: Chỉ hiện khóa đang tuyển sinh */}
          <div className="pb-4 border-b border-[#E2ECE7] dark:border-[#1E2D24]">
            <label className="flex items-center justify-between gap-3 cursor-pointer">
              <span className="text-xs font-semibold text-[#0F172A] dark:text-[#ECFDF5]">
                Chỉ hiện khóa đang mở đăng ký
              </span>
              <input
                type="checkbox"
                checked={onlyOpeningCohorts}
                onChange={(e) => setOnlyOpeningCohorts(e.target.checked)}
                className="w-4 h-4 accent-[#10B981] rounded cursor-pointer"
              />
            </label>
          </div>

          {/* Category Filter */}
          <div className="space-y-2">
            <div className="text-xs font-semibold text-[#0F172A] dark:text-[#ECFDF5]">
              Lĩnh vực
            </div>
            <div className="space-y-1">
              <button
                type="button"
                onClick={() => setSelectedCategory('ALL')}
                className={`w-full flex items-center justify-between gap-2 text-left px-3 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                  selectedCategory === 'ALL'
                    ? 'bg-[#D1FAE5] dark:bg-emerald-950/90 text-[#065F46] dark:text-emerald-300 font-semibold'
                    : 'text-[#475569] dark:text-[#94A3B8] hover:bg-[#F7FBF9] dark:hover:bg-white/5'
                }`}
              >
                <span className="truncate">Tất cả khóa học</span>
                <span className="font-mono text-[11px] opacity-80 tabular-nums">
                  {totalCourseCount}
                </span>
              </button>
              {realCategories.map((cat) => {
                const CatIcon = getCategoryFallbackIcon(cat);
                const countVal =
                  categoryCountsMap.get(String(cat.id)) ?? cat.courseCount ?? cat.count ?? 0;
                const isSelected = selectedCategory === cat.name || selectedCategory === cat.slug;
                return (
                  <button
                    key={String(cat.id)}
                    type="button"
                    onClick={() => setSelectedCategory(cat.name)}
                    className={`w-full flex items-center justify-between gap-2 text-left px-3 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-[#D1FAE5] dark:bg-emerald-950/90 text-[#065F46] dark:text-emerald-300 font-semibold'
                        : 'text-[#475569] dark:text-[#94A3B8] hover:bg-[#F7FBF9] dark:hover:bg-white/5'
                    }`}
                  >
                    <span className="inline-flex items-center gap-2 min-w-0">
                      <CatIcon className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
                      <span className="truncate">{cat.name}</span>
                    </span>
                    <span className="font-mono text-[11px] opacity-80 tabular-nums shrink-0">
                      {countVal}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Difficulty Filter */}
          <div className="space-y-2 pt-3 border-t border-[#E2ECE7] dark:border-[#1E2D24]">
            <div className="text-xs font-semibold text-[#0F172A] dark:text-[#ECFDF5]">
              Trình độ
            </div>
            <div className="space-y-1">
              {[1, 2, 3, 4, 5].map((lvl) => {
                const active = selectedDifficulty === lvl;
                const info = DIFFICULTY_LABELS[lvl];
                return (
                  <button
                    key={lvl}
                    type="button"
                    onClick={() => setSelectedDifficulty(active ? null : lvl)}
                    className={`w-full flex items-center justify-between px-3 py-1.5 rounded-lg text-xs transition-colors cursor-pointer ${
                      active
                        ? 'bg-[#D1FAE5] dark:bg-emerald-950/90 text-[#065F46] dark:text-emerald-300 font-semibold'
                        : 'text-[#475569] dark:text-[#94A3B8] hover:bg-[#F7FBF9] dark:hover:bg-white/5'
                    }`}
                  >
                    <span>{info.label}</span>
                    <span className={`font-mono text-[11px] font-semibold tabular-nums ${info.colorClass}`}>
                      {lvl}/5
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Target Skills */}
          <div className="space-y-2.5 pt-3 border-t border-[#E2ECE7] dark:border-[#1E2D24]">
            <div className="text-xs font-semibold text-[#0F172A] dark:text-[#ECFDF5]">
              Kỹ năng
            </div>
            <div className="flex flex-wrap gap-1.5">
              {targetSkillNames.map((skill) => {
                const active = selectedSkill === skill;
                return (
                  <button
                    key={skill}
                    type="button"
                    onClick={() => setSelectedSkill(active ? null : skill)}
                    className={`px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                      active
                        ? 'bg-[#10B981] text-white font-semibold'
                        : 'bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] text-[#0F172A] dark:text-[#ECFDF5] hover:border-[#10B981]'
                    }`}
                  >
                    {skill}
                  </button>
                );
              })}
            </div>
          </div>
        </aside>

        {/* Right Area: Search & Sort Bar + 3-Column Grid */}
        <div className="flex-1 min-w-0 space-y-6">
          {/* Top Search & Sort Bar */}
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 rounded-xl bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] p-3">
            <div className="flex items-center gap-2.5 flex-1 px-2">
              <Search className="w-4 h-4 text-[#10B981] shrink-0" />
              <input
                type="text"
                aria-label="Tìm kiếm trong danh mục khóa học"
                value={searchQueryGlobal}
                onChange={(e) => setSearchQueryGlobal(e.target.value)}
                placeholder="Tìm tên khóa học, kỹ năng (Python, AI, SQL) hoặc mã lớp..."
                className="w-full bg-transparent text-xs sm:text-sm text-[#0F172A] dark:text-[#ECFDF5] placeholder:text-[#475569] dark:placeholder:text-[#94A3B8] focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <label htmlFor="catalog-sort" className="text-xs text-[#475569] dark:text-[#94A3B8]">
                Sắp xếp:
              </label>
              <select
                id="catalog-sort"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
                className="px-3 py-1.5 rounded-lg bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] text-xs font-medium text-[#0F172A] dark:text-[#ECFDF5]"
              >
                <option value="POPULAR">Phổ biến nhất</option>
                <option value="PRICE_ASC">Học phí thấp đến cao</option>
                <option value="DIFFICULTY">Trình độ cao đến thấp</option>
              </select>
            </div>
          </div>

          {/* 3-Column Course Grid */}
          {filteredCourses.length === 0 ? (
            <div className="rounded-xl bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] p-12 text-center space-y-4">
              <EmptyStateBotanicalIllustration className="w-16 h-16 mx-auto" />
              <div className="space-y-1">
                <h3 className="text-base font-bold text-[#0F172A] dark:text-[#ECFDF5]">
                  Không tìm thấy khóa học phù hợp
                </h3>
                <p className="text-xs text-[#475569] dark:text-[#94A3B8]">
                  Thử bỏ bớt điều kiện lọc hoặc nhấn Đặt lại để xem toàn bộ các khóa học đang mở.
                </p>
              </div>
              <button
                type="button"
                onClick={handleResetFilters}
                className="px-4 py-2 rounded-lg bg-[#10B981] text-white text-xs font-semibold hover:bg-[#059669] transition-colors cursor-pointer whitespace-nowrap"
              >
                Xem tất cả khóa học
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
              {filteredCourses.map((course) => {
                const courseCohorts = getCourseCohorts(course);
                const openCohorts = courseCohorts.filter(
                  (c) => c.status === 'OPENING' || c.status === 'ONGOING'
                );
                const primaryCohort =
                  courseCohorts.find((c) => c.status === 'OPENING') ??
                  courseCohorts.find((c) => c.status === 'ONGOING') ??
                  courseCohorts[0];
                const diffInfo = DIFFICULTY_LABELS[course.difficultyLevel];

                return (
                  <article
                    key={course.id}
                    className="rounded-xl bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] p-5 flex flex-col justify-between space-y-4 hover:border-[#10B981] transition-colors"
                  >
                    <div className="space-y-3">
                      <div className="flex items-center justify-between gap-2 text-xs text-[#475569] dark:text-[#94A3B8]">
                        <span className="truncate">{course.category}</span>
                        <span className={`font-semibold shrink-0 ${diffInfo?.colorClass ?? ''}`}>
                          {diffInfo?.shortLabel ?? `Cấp ${course.difficultyLevel}`}
                        </span>
                      </div>

                      <h3 className="text-base font-bold text-[#0F172A] dark:text-[#ECFDF5] leading-snug">
                        <a
                          href={`/courses/${course.slug}`}
                          onClick={(e) => {
                            e.preventDefault();
                            navigate(`/courses/${course.slug}`);
                          }}
                          className="hover:text-[#059669] dark:hover:text-[#34D399]"
                        >
                          {course.title}
                        </a>
                      </h3>

                      <p className="text-xs text-[#475569] dark:text-[#94A3B8] leading-relaxed line-clamp-3">
                        {course.shortDescription}
                      </p>

                      {/* Skills summary line */}
                      <div className="text-xs text-[#065F46] dark:text-emerald-300 font-medium pt-1 line-clamp-2">
                        {course.skills.map((s) => s.name).join(' · ')}
                      </div>

                      {primaryCohort && (
                        <div className="pt-3 border-t border-[#E2ECE7] dark:border-[#1E2D24] space-y-1.5 text-xs text-[#475569] dark:text-[#94A3B8]">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono font-semibold text-[#059669] dark:text-[#34D399]">
                              {primaryCohort.code}
                            </span>
                            <span className="inline-flex items-center gap-1 tabular-nums">
                              <Users className="w-3.5 h-3.5 text-[#10B981]" />
                              {primaryCohort.enrolledCount} học viên
                              {openCohorts.length > 1 && (
                                <span className="text-[#059669] dark:text-[#34D399] font-semibold">
                                  · {openCohorts.length} đợt mở
                                </span>
                              )}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <Calendar className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
                            <span>
                              Khai giảng {primaryCohort.startDate} · {formatScheduleSlots(primaryCohort.scheduleSlots)}
                            </span>
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="pt-4 border-t border-[#E2ECE7] dark:border-[#1E2D24] flex items-center justify-between gap-2">
                      <div>
                        <div className="text-[11px] text-[#475569] dark:text-[#94A3B8] tabular-nums">
                          Đánh giá {course.ratingAvg}/5 ({course.reviewCount})
                        </div>
                        <div className="text-sm font-mono font-bold text-[#0F172A] dark:text-[#ECFDF5] tabular-nums">
                          {primaryCohort ? formatVnd(primaryCohort.tuitionVnd) : 'Liên hệ'}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => navigate(`/courses/${course.slug}`)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#10B981] hover:bg-[#059669] text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <span>Xem chi tiết</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
