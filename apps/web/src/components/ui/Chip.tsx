import React from 'react';
import { cn } from '../../utils/cn';

export interface ChipProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  selected?: boolean;
  icon?: React.ReactNode;
}

/** Chip bấm được (filter, lựa chọn) với trạng thái selected nhất quán. */
export const Chip: React.FC<ChipProps> = ({
  selected = false,
  icon,
  className,
  children,
  type = 'button',
  ...rest
}) => (
  <button
    type={type}
    className={cn(
      'inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer',
      'focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/40',
      selected
        ? 'bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright border border-brand/40'
        : 'bg-surface dark:bg-surface-dark text-muted dark:text-muted-dark border border-line dark:border-line-dark hover:border-brand hover:text-brand-strong dark:hover:text-brand-bright',
      className
    )}
    {...rest}
  >
    {icon}
    {children}
  </button>
);

export default Chip;
