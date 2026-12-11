import React from 'react';
import { cn } from '../../utils/cn';
import { IconTile } from './IconTile';

export interface EmptyStateProps {
  icon?: React.ReactNode;
  title: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  icon,
  title,
  description,
  action,
  className,
}) => (
  <div
    className={cn(
      'flex flex-col items-center justify-center text-center gap-3 rounded-2xl border border-dashed border-line dark:border-line-dark bg-canvas dark:bg-surface-muted-dark px-6 py-12',
      className
    )}
  >
    {icon && (
      <IconTile tone="brand" size="lg">
        {icon}
      </IconTile>
    )}
    <div className="space-y-1">
      <h3 className="text-base font-bold text-ink dark:text-ink-dark">{title}</h3>
      {description && (
        <p className="text-sm text-muted dark:text-muted-dark max-w-md">{description}</p>
      )}
    </div>
    {action && <div className="pt-1">{action}</div>}
  </div>
);

export default EmptyState;
