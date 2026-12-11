import React, { useState } from 'react';
import { Search, X, ArrowRight, BookOpen, ShieldCheck } from 'lucide-react';
import { useAcademy } from '../context/AcademyContext';
import { formatVnd, formatScheduleSlots } from '../utils/academyLogic';

export const CommandPaletteModal: React.FC = () => {
  const {
    isCommandPaletteOpen,
    setCommandPaletteOpen,
    courses,
    cohorts,
    navigate,
    role,
    toggleTheme,
  } = useAcademy();
  const [query, setQuery] = useState('');

  if (!isCommandPaletteOpen) return null;

  const q = query.trim().toLowerCase();

  const matchedCourses = courses.filter(
    (c) =>
      !q ||
      c.title.toLowerCase().includes(q) ||
      c.category.toLowerCase().includes(q) ||
      c.skills.some((s) => s.name.toLowerCase().includes(q))
  );

  const matchedCohorts = cohorts.filter(
    (c) =>
      !q ||
      c.code.toLowerCase().includes(q) ||
      c.name.toLowerCase().includes(q) ||
      formatScheduleSlots(c.scheduleSlots).toLowerCase().includes(q)
  );

  const quickZones = [
    { label: 'Trang Chủ Học Viện', path: '/', allowedRoles: ['GUEST', 'STUDENT', 'INSTRUCTOR', 'ADMIN'] },
    { label: 'Danh Mục & Bộ Lọc Khóa Học', path: '/courses', allowedRoles: ['GUEST', 'STUDENT', 'INSTRUCTOR', 'ADMIN'] },
    { label: 'Về Học Viện & Câu Hỏi Thường Gặp', path: '/about', allowedRoles: ['GUEST', 'STUDENT', 'INSTRUCTOR', 'ADMIN'] },
    { label: 'Trợ Lý Tư Vấn Lộ Trình Học', path: '/advisor', allowedRoles: ['GUEST', 'STUDENT', 'INSTRUCTOR', 'ADMIN'] },
    { label: 'Góc Học Tập Học Viên', path: '/app', allowedRoles: ['STUDENT', 'ADMIN'] },
    { label: 'Hồ sơ năng lực của tôi', path: '/app/profile-cv', allowedRoles: ['STUDENT', 'ADMIN'] },
    { label: 'Luyện phỏng vấn (Duyệt CV & Phỏng vấn giọng nói)', path: '/app/mock-interview', allowedRoles: ['STUDENT', 'ADMIN'] },
    { label: 'Kỹ năng & Tiến độ học tập', path: '/app/progress', allowedRoles: ['STUDENT', 'ADMIN'] },
    { label: 'Cổng Giảng Dạy Giảng Viên', path: '/teach', allowedRoles: ['INSTRUCTOR', 'ADMIN'] },
    { label: 'Hệ Thống Quản Trị Học Viện', path: '/admin', allowedRoles: ['ADMIN'] },
  ].filter(
    (z) =>
      z.allowedRoles.includes(role) &&
      (!q || z.label.toLowerCase().includes(q) || z.path.toLowerCase().includes(q))
  );

  const handleSelect = (path: string) => {
    setCommandPaletteOpen(false);
    navigate(path);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Tìm kiếm nhanh khóa học, đợt khai giảng và màn hình"
      className="fixed inset-0 z-50 flex items-start justify-center pt-20 px-4 bg-slate-950/60 backdrop-blur-xs"
      onClick={() => setCommandPaletteOpen(false)}
    >
      <div
        className="w-full max-w-2xl rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card shadow-overlay overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Search Input Header */}
        <div className="flex items-center gap-3 px-4 py-3.5 border-b border-line dark:border-line-dark">
          <Search className="w-4 h-4 text-brand shrink-0" />
          <input
            type="text"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Tìm khóa học, mã lớp học, kỹ năng hoặc màn hình..."
            className="w-full bg-transparent text-sm text-ink dark:text-ink-dark placeholder:text-muted dark:placeholder:text-muted-dark focus:outline-none"
          />
          <button
            type="button"
            onClick={() => setCommandPaletteOpen(false)}
            aria-label="Đóng bảng tìm kiếm"
            className="p-1 rounded-md text-muted dark:text-muted-dark hover:text-ink dark:hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Results Container */}
        <div className="max-h-[420px] overflow-y-auto p-4 space-y-5 text-xs">
          {/* Cohorts */}
          {matchedCohorts.length > 0 && (
            <div>
              <div className="text-[11px] font-semibold text-muted dark:text-muted-dark mb-2">
                Đợt học đang mở ghi danh
              </div>
              <div className="space-y-1.5">
                {matchedCohorts.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => {
                      const matchedCourse = courses.find((cr) => cr.id === c.courseId);
                      handleSelect(
                        matchedCourse
                          ? `/courses/${matchedCourse.slug}?cohort=${c.code}`
                          : `/courses`
                      );
                    }}
                    className="w-full flex items-center justify-between gap-4 px-3 py-2.5 rounded-lg hover:bg-canvas dark:hover:bg-white/5 text-left transition-colors cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-semibold text-brand-hover dark:text-brand-bright">
                          {c.code}
                        </span>
                        <span className="text-muted dark:text-muted-dark">·</span>
                        <span className="font-medium text-ink dark:text-ink-dark truncate">
                          {c.name}
                        </span>
                      </div>
                      <div className="text-[11px] text-muted dark:text-muted-dark mt-0.5">
                        Khai giảng {c.startDate} · {formatScheduleSlots(c.scheduleSlots)}
                      </div>
                    </div>
                    <span className="font-mono font-semibold text-ink dark:text-ink-dark shrink-0">
                      {formatVnd(c.tuitionVnd)}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Courses */}
          {matchedCourses.length > 0 && (
            <div>
              <div className="text-[11px] font-semibold text-muted dark:text-muted-dark mb-2">
                Chương trình đào tạo
              </div>
              <div className="space-y-1.5">
                {matchedCourses.map((cr) => (
                  <button
                    key={cr.id}
                    type="button"
                    onClick={() => handleSelect(`/courses/${cr.slug}`)}
                    className="w-full flex items-center justify-between gap-4 px-3 py-2 rounded-lg hover:bg-canvas dark:hover:bg-white/5 text-left transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <BookOpen className="w-4 h-4 text-brand shrink-0" />
                      <span className="font-medium text-ink dark:text-ink-dark truncate">
                        {cr.title}
                      </span>
                    </div>
                    <span className="text-muted dark:text-muted-dark shrink-0">
                      {cr.category}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Quick Zone Navigation */}
          <div>
            <div className="text-[11px] font-semibold text-muted dark:text-muted-dark mb-2">
              Điều hướng nhanh
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              {quickZones.map((z) => (
                <button
                  key={z.path}
                  type="button"
                  onClick={() => handleSelect(z.path)}
                  className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg border border-line dark:border-line-dark hover:border-brand text-left transition-colors cursor-pointer"
                >
                  <span className="truncate font-medium text-ink dark:text-ink-dark">
                    {z.label}
                  </span>
                  <ArrowRight className="w-3.5 h-3.5 text-brand shrink-0" />
                </button>
              ))}
            </div>
          </div>

          {/* Theme Action */}
          <div className="pt-2 border-t border-line dark:border-line-dark flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                toggleTheme();
                setCommandPaletteOpen(false);
              }}
              className="inline-flex items-center gap-1 text-brand-hover dark:text-brand-bright font-medium cursor-pointer"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Đổi giao diện Sáng/Tối</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
