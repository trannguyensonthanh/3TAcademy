import React from 'react';
import {
  Brain,
  Server,
  Database,
  Code2,
  Cloud,
  Cpu,
  LineChart,
  Sparkles,
  type LucideIcon,
} from 'lucide-react';

/**
 * CoverArt — ảnh bìa gradient theo chủ đề (không cần ảnh thật).
 * Dùng cho thẻ khóa học / buổi học để trang trông sống động như Coursera/Udemy.
 * Màu & icon được chọn theo từ khóa trong category/title (deterministic).
 */

type Theme = { from: string; via: string; to: string; Icon: LucideIcon };

const THEMES: Record<string, Theme> = {
  ai: { from: '#6D28D9', via: '#7C3AED', to: '#4F46E5', Icon: Brain },
  backend: { from: '#0369A1', via: '#0EA5E9', to: '#0891B2', Icon: Server },
  data: { from: '#047857', via: '#10B981', to: '#0D9488', Icon: Database },
  python: { from: '#B45309', via: '#F59E0B', to: '#D97706', Icon: Code2 },
  cloud: { from: '#1E3A8A', via: '#2563EB', to: '#0EA5E9', Icon: Cloud },
  ml: { from: '#BE185D', via: '#EC4899', to: '#8B5CF6', Icon: Cpu },
  analytics: { from: '#065F46', via: '#059669', to: '#15803D', Icon: LineChart },
  default: { from: '#047857', via: '#10B981', to: '#0D9488', Icon: Sparkles },
};

const THEME_KEYS = Object.keys(THEMES).filter((k) => k !== 'default');

export function pickCoverTheme(seed = ''): Theme {
  const s = seed.toLowerCase();
  if (/\b(ai|rag|llm|gpt)\b/.test(s) || /(trí tuệ|agent|ngôn ngữ lớn)/.test(s)) return THEMES.ai;
  if (/\bapi\b/.test(s) || /(backend|distributed|hệ thống|server|microservice)/.test(s)) return THEMES.backend;
  if (/(data|dữ liệu|lakehouse|streaming|kafka|warehouse)/.test(s)) return THEMES.data;
  if (/\bsql\b/.test(s) || /(python|lập trình|pandas)/.test(s)) return THEMES.python;
  if (/(cloud|devops|docker|kubernetes|hạ tầng)/.test(s)) return THEMES.cloud;
  if (/\bml\b/.test(s) || /(machine learning|deep learning|pytorch|mô hình)/.test(s)) return THEMES.ml;
  if (/(analytic|phân tích|báo cáo|dashboard|thống kê)/.test(s)) return THEMES.analytics;
  // deterministic fallback by char sum
  if (s) {
    const n = s.split('').reduce((a, c) => a + c.charCodeAt(0), 0);
    return THEMES[THEME_KEYS[n % THEME_KEYS.length]];
  }
  return THEMES.default;
}

export const CoverArt: React.FC<{
  seed?: string;
  className?: string;
  iconClassName?: string;
  children?: React.ReactNode;
  rounded?: string;
}> = ({ seed = '', className = '', iconClassName = 'w-16 h-16', children, rounded = 'rounded-2xl' }) => {
  const { from, via, to, Icon } = pickCoverTheme(seed);
  return (
    <div
      className={`relative overflow-hidden ${rounded} ${className}`}
      style={{ background: `linear-gradient(135deg, ${from} 0%, ${via} 55%, ${to} 100%)` }}
    >
      {/* Hoạ tiết chấm bi */}
      <div
        className="absolute inset-0 opacity-[0.18]"
        style={{
          backgroundImage: 'radial-gradient(circle, #fff 1px, transparent 1.4px)',
          backgroundSize: '14px 14px',
        }}
      />
      {/* Khối sáng mềm */}
      <div className="absolute -top-8 -right-6 w-28 h-28 rounded-full bg-white/20 blur-xl" />
      <div className="absolute -bottom-10 -left-6 w-32 h-32 rounded-full bg-black/10 blur-xl" />
      {/* Icon chủ đề lớn, mờ */}
      <Icon className={`absolute -bottom-3 -right-2 text-white/25 ${iconClassName}`} strokeWidth={1.5} />
      {/* Nội dung phủ lên (vd: nút play) */}
      {children && <div className="relative z-10 w-full h-full flex items-center justify-center">{children}</div>}
    </div>
  );
};

export default CoverArt;
