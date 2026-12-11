import React from 'react';
import { cn } from '../../utils/cn';

export interface SpinnerProps {
  size?: number;
  className?: string;
  label?: string;
}

export const Spinner: React.FC<SpinnerProps> = ({ size = 20, className, label }) => (
  <span
    role="status"
    aria-label={label || 'Đang tải'}
    className={cn('inline-block rounded-full border-2 border-brand border-t-transparent animate-spin', className)}
    style={{ width: size, height: size }}
  />
);

export interface SkeletonProps extends React.HTMLAttributes<HTMLDivElement> {}

export const Skeleton: React.FC<SkeletonProps> = ({ className, ...rest }) => (
  <div
    className={cn('animate-pulse rounded-lg bg-line/60 dark:bg-line-dark/60', className)}
    {...rest}
  />
);

export default Spinner;
