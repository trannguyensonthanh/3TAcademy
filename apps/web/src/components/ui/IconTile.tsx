import React from 'react';
import { cn } from '../../utils/cn';

export type IconTileTone = 'brand' | 'neutral' | 'warning' | 'danger' | 'info';
export type IconTileSize = 'sm' | 'md' | 'lg';

const toneClasses: Record<IconTileTone, string> = {
  brand: 'bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright',
  neutral:
    'bg-canvas dark:bg-surface-muted-dark text-muted dark:text-muted-dark border border-line dark:border-line-dark',
  warning: 'bg-warning/15 text-warning-strong dark:text-warning-bright',
  danger: 'bg-danger/12 text-danger',
  info: 'bg-info/12 text-info',
};

const sizeClasses: Record<IconTileSize, string> = {
  sm: 'w-9 h-9 rounded-lg',
  md: 'w-11 h-11 rounded-xl',
  lg: 'w-14 h-14 rounded-2xl',
};

export interface IconTileProps extends React.HTMLAttributes<HTMLDivElement> {
  tone?: IconTileTone;
  size?: IconTileSize;
}

/** Ô icon vuông bo góc — thay cho idiom lặp khắp app. */
export const IconTile: React.FC<IconTileProps> = ({
  tone = 'brand',
  size = 'md',
  className,
  children,
  ...rest
}) => (
  <div
    className={cn(
      'inline-flex items-center justify-center shrink-0',
      toneClasses[tone],
      sizeClasses[size],
      className
    )}
    {...rest}
  >
    {children}
  </div>
);

export default IconTile;
