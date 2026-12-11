import React from 'react';
import { cn } from '../../utils/cn';
import { Card } from './Card';

export interface StatProps {
  label: React.ReactNode;
  value: React.ReactNode;
  hint?: React.ReactNode;
  icon?: React.ReactNode;
  /** Màu hiển thị cho giá trị (vd xu hướng). */
  valueClassName?: string;
  className?: string;
}

/** Ô KPI/metric nhất quán. */
export const Stat: React.FC<StatProps> = ({
  label,
  value,
  hint,
  icon,
  valueClassName,
  className,
}) => (
  <Card elevation="card" padded={false} className={cn('p-5', className)}>
    <div className="flex items-start justify-between gap-3">
      <div className="space-y-1 min-w-0">
        <p className="text-xs font-semibold text-muted dark:text-muted-dark truncate">
          {label}
        </p>
        <p
          className={cn(
            'text-2xl tabular-nums font-bold text-ink dark:text-ink-dark ',
            valueClassName
          )}
        >
          {value}
        </p>
        {hint && <p className="text-xs text-muted dark:text-muted-dark">{hint}</p>}
      </div>
      {icon && (
        <span className="inline-flex items-center justify-center w-10 h-10 rounded-xl bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright shrink-0">
          {icon}
        </span>
      )}
    </div>
  </Card>
);

export default Stat;
