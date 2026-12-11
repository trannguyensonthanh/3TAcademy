import React from 'react';
import { cn } from '../../utils/cn';

export interface SectionHeadingProps {
  /** Nhãn nhỏ phía trên tiêu đề (eyebrow). */
  eyebrow?: React.ReactNode;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  align?: 'left' | 'center';
  as?: 'h1' | 'h2' | 'h3';
  actions?: React.ReactNode;
  className?: string;
}

const titleSize: Record<NonNullable<SectionHeadingProps['as']>, string> = {
  h1: 'text-2xl sm:text-3xl',
  h2: 'text-xl sm:text-2xl',
  h3: 'text-lg sm:text-xl',
};

export const SectionHeading: React.FC<SectionHeadingProps> = ({
  eyebrow,
  title,
  subtitle,
  align = 'left',
  as = 'h2',
  actions,
  className,
}) => {
  const Tag = as;
  const centered = align === 'center';
  return (
    <div
      className={cn(
        'flex gap-4',
        centered ? 'flex-col items-center text-center' : 'items-start justify-between flex-wrap',
        className
      )}
    >
      <div className={cn('space-y-1.5', centered && 'max-w-2xl')}>
        {eyebrow && (
          <span className="inline-block text-xs font-semibold text-brand-strong dark:text-brand-bright">
            {eyebrow}
          </span>
        )}
        <Tag className={cn('font-bold tracking-tight text-ink dark:text-ink-dark', titleSize[as])}>
          {title}
        </Tag>
        {subtitle && (
          <p className="text-sm text-muted dark:text-muted-dark leading-relaxed">{subtitle}</p>
        )}
      </div>
      {actions && !centered && <div className="shrink-0 flex items-center gap-2">{actions}</div>}
    </div>
  );
};

export default SectionHeading;
