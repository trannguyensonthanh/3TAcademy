import React from 'react';
import { cn } from '../../utils/cn';

export type BadgeTone = 'brand' | 'neutral' | 'warning' | 'danger' | 'info';

const toneClasses: Record<BadgeTone, string> = {
  brand: 'bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright',
  neutral:
    'bg-canvas dark:bg-surface-muted-dark text-muted dark:text-muted-dark border border-line dark:border-line-dark',
  warning: 'bg-warning/15 text-warning-strong dark:text-warning-bright',
  danger: 'bg-danger/12 text-danger',
  info: 'bg-info/12 text-info',
};

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
  /** Dùng font mono + tabular-nums cho mã/con số. */
  mono?: boolean;
  icon?: React.ReactNode;
}

export const Badge: React.FC<BadgeProps> = ({
  tone = 'brand',
  mono = false,
  icon,
  className,
  children,
  ...rest
}) => (
  <span
    className={cn(
      'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold',
      mono && 'font-mono',
      toneClasses[tone],
      className
    )}
    {...rest}
  >
    {icon}
    {children}
  </span>
);

export default Badge;
