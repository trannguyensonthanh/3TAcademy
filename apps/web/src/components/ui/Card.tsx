import React from 'react';
import { cn } from '../../utils/cn';

export type CardElevation = 'flat' | 'card' | 'raised';

const elevationClasses: Record<CardElevation, string> = {
  flat: '',
  card: 'shadow-card',
  raised: 'shadow-raised',
};

export interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  elevation?: CardElevation;
  /** Bật hiệu ứng hover viền brand (dùng cho card bấm được). */
  interactive?: boolean;
  padded?: boolean;
  as?: React.ElementType;
}

export const Card = React.forwardRef<HTMLDivElement, CardProps>(
  (
    { elevation = 'card', interactive = false, padded = true, as, className, children, ...rest },
    ref
  ) => {
    const Comp = (as || 'div') as React.ElementType;
    return (
      <Comp
        ref={ref}
        className={cn(
          'rounded-2xl bg-surface dark:bg-surface-dark border border-line dark:border-line-dark',
          padded && 'p-6',
          elevationClasses[elevation],
          interactive && 'transition-colors hover:border-brand cursor-pointer',
          className
        )}
        {...rest}
      >
        {children}
      </Comp>
    );
  }
);

Card.displayName = 'Card';

export default Card;
