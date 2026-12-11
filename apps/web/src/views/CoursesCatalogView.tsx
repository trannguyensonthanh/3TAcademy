import React, { useState, useMemo } from 'react';
import {
  Search,
  RotateCcw,
  Calendar,
  Users,
  ArrowRight,
  Star,
  Cpu,
  Cloud,
  Database,
} from 'lucide-react';
import { useAcademy } from '../context/AcademyContext';
import { CourseCategoryItem } from '../types/domain';
import { formatVnd, formatScheduleSlots } from '../utils/academyLogic';
import { Button, EmptyState, CoverArt } from '../components/ui';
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
  1: { label: 'Nhập môn', shortLabel: 'Nhập môn', colorClass: 'text-brand-hover dark:text-brand-bright' },
  2: { label: 'Cơ bản', shortLabel: 'Cơ bản', colorClass: 'text-brand-hover dark:text-brand-bright' },
  3: { label: 'Trung cấp', shortLabel: 'Trung cấp', colorClass: 'text-warning-deep dark:text-warning-bright' },
  4: { label: 'Nâng cao', shortLabel: 'Nâng cao', colorClass: 'text-warning-deep dark:text-warning-bright' },
  5: { label: 'Chuyên sâu', shortLabel: 'Chuyên sâu', colorClass: 'text-danger-hover dark:text-danger-bright' },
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
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-ink dark:text-ink-dark">
          Khóa học &amp; Lịch khai giảng
        </h1>
      </div>

      <PersonalizedCourseRecommendationsSection variant="CATALOG_HERO" maxItems={3} />

      <div className="flex flex-col lg:flex-row gap-6 items-start">
        {/* Left Sidebar Filter (280px on desktop) */}
        <aside className="w-full lg:w-[280px] shrink-0 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-5 space-y-6">
          <div className="flex items-center justify-between pb-3 border-b border-line dark:border-line-dark">
            <h2 className="text-sm font-bold text-ink dark:text-ink-dark">
              Bộ lọc
            </h2>
            <button
              type="button"
              onClick={handleResetFilters}
              className="inline-flex items-center gap-1 text-xs font-medium text-brand-hover dark:text-brand-bright hover:underline cursor-pointer whitespace-nowrap shrink-0"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Đặt lại</span>
            </button>
          </div>

          {/* Toggle: Chỉ hiện khóa đang tuyển sinh */}
          <div className="pb-4 border-b border-line dark:border-line-dark">
            <label className="flex items-center justify-between gap-3 cursor-pointer">
              <span className="text-xs font-semibold text-ink dark:text-ink-dark">
                Chỉ hiện khóa đang mở đăng ký
              </span>
              <input
                type="checkbox"
                checked={onlyOpeningCohorts}
                onChange={(e) => setOnlyOpeningCohorts(e.target.checked)}
                className="w-4 h-4 accent-brand rounded cursor-pointer"
              />
            </label>
          </div>

          {/* Category Filter */}
          <div className="space-y-2">
            <div className="text-xs font-semibold text-ink dark:text-ink-dark">
              Lĩnh vực
            </div>
            <div className="space-y-1">
              <button
                type="button"
                onClick={() => setSelectedCategory('ALL')}
                className={`w-full flex items-center justify-between gap-2 text-left px-3 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                  selectedCategory === 'ALL'
                    ? 'bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright font-semibold'
                    : 'text-muted dark:text-muted-dark hover:bg-canvas dark:hover:bg-white/5'
                }`}
              >
                <span className="truncate">Tất cả khóa học</span>
                <span className="tabular-nums text-[11px] opacity-80 ">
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
                        ? 'bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright font-semibold'
                        : 'text-muted dark:text-muted-dark hover:bg-canvas dark:hover:bg-white/5'
                    }`}
                  >
                    <span className="inline-flex items-center gap-2 min-w-0">
                      <CatIcon className="w-3.5 h-3.5 text-brand shrink-0" />
                      <span className="truncate">{cat.name}</span>
                    </span>
                    <span className="tabular-nums text-[11px] opacity-80  shrink-0">
                      {countVal}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Difficulty Filter */}
          <div className="space-y-2 pt-3 border-t border-line dark:border-line-dark">
            <div className="text-xs font-semibold text-ink dark:text-ink-dark">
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
                        ? 'bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright font-semibold'
                        : 'text-muted dark:text-muted-dark hover:bg-canvas dark:hover:bg-white/5'
                    }`}
                  >
                    <span>{info.label}</span>
                    <span className={`tabular-nums text-[11px] font-semibold  ${info.colorClass}`}>
                      {lvl}/5
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Target Skills */}
          <div className="space-y-2.5 pt-3 border-t border-line dark:border-line-dark">
            <div className="text-xs font-semibold text-ink dark:text-ink-dark">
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
                        ? 'bg-brand text-white font-semibold'
                        : 'bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark text-ink dark:text-ink-dark hover:border-brand'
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
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-3">
            <div className="flex items-center gap-2.5 flex-1 px-2">
              <Search className="w-4 h-4 text-brand shrink-0" />
              <input
                type="text"
                aria-label="Tìm kiếm trong danh mục khóa học"
                value={searchQueryGlobal}
                onChange={(e) => setSearchQueryGlobal(e.target.value)}
                placeholder="Tìm khóa học hoặc kỹ năng..."
                className="w-full bg-transparent text-sm text-ink dark:text-ink-dark placeholder:text-faint focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <label htmlFor="catalog-sort" className="text-xs text-muted dark:text-muted-dark">
                Sắp xếp:
              </label>
              <select
                id="catalog-sort"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
                className="px-3 py-1.5 rounded-lg bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark text-xs font-medium text-ink dark:text-ink-dark"
              >
                <option value="POPULAR">Phổ biến nhất</option>
                <option value="PRICE_ASC">Học phí thấp đến cao</option>
                <option value="DIFFICULTY">Trình độ cao đến thấp</option>
              </select>
            </div>
          </div>

          {/* 3-Column Course Grid */}
          {filteredCourses.length === 0 ? (
            <EmptyState
              icon={<Search className="w-6 h-6" />}
              title="Không tìm thấy khóa học phù hợp"
              description="Thử bỏ bớt bộ lọc."
              action={
                <Button size="sm" onClick={handleResetFilters}>
                  Xem tất cả khóa học
                </Button>
              }
            />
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
                    onClick={() => navigate(`/courses/${course.slug}`)}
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
                        {diffInfo?.shortLabel ?? `Lv.${course.difficultyLevel}`}
                      </span>
                    </div>

                    <div className="p-5 flex flex-col flex-1">
                    <h3 className="text-base font-bold text-ink dark:text-ink-dark leading-snug group-hover:text-brand-hover dark:group-hover:text-brand-bright transition-colors">
                      {course.title}
                    </h3>

                    <p className="mt-2 text-sm text-muted dark:text-muted-dark leading-relaxed line-clamp-2">
                      {course.shortDescription}
                    </p>

                    {primaryCohort && (
                      <div className="mt-4 pt-4 border-t border-line dark:border-line-dark space-y-2 text-xs text-muted dark:text-muted-dark">
                        <div className="flex items-center gap-2">
                          <Calendar className="w-3.5 h-3.5 text-brand shrink-0" />
                          <span className="truncate">
                            Khai giảng <strong className="tabular-nums text-ink dark:text-ink-dark">{primaryCohort.startDate}</strong>
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <Users className="w-3.5 h-3.5 text-brand shrink-0" />
                          <span className="tabular-nums">
                            {primaryCohort.enrolledCount} học viên
                            {openCohorts.length > 1 && ` · ${openCohorts.length} đợt mở`}
                          </span>
                        </div>
                      </div>
                    )}

                    <div className="mt-4 pt-4 border-t border-line dark:border-line-dark flex items-end justify-between gap-2">
                      <div>
                        {course.ratingAvg > 0 && (
                          <div className="flex items-center gap-1 text-[11px] text-muted dark:text-muted-dark tabular-nums">
                            <Star className="w-3 h-3 fill-warning text-warning" />
                            {course.ratingAvg}/5 · {course.reviewCount} đánh giá
                          </div>
                        )}
                        <div className="text-base tabular-nums font-bold text-ink dark:text-ink-dark ">
                          {primaryCohort ? formatVnd(primaryCohort.tuitionVnd) : 'Liên hệ'}
                        </div>
                      </div>
                      <span className="inline-flex items-center gap-1 text-sm font-semibold text-brand-hover dark:text-brand-bright shrink-0">
                        Chi tiết
                        <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
                      </span>
                    </div>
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
