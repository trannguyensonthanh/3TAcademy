import React from 'react';
import { cn } from '../../utils/cn';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'subtle';
export type ButtonSize = 'sm' | 'md' | 'lg';

const base =
  'inline-flex items-center justify-center gap-2 font-semibold rounded-xl transition-colors cursor-pointer select-none ' +
  'focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas dark:focus-visible:ring-offset-canvas-dark ' +
  'disabled:opacity-60 disabled:cursor-not-allowed disabled:pointer-events-none';

const variantClasses: Record<ButtonVariant, string> = {
  primary: 'bg-brand hover:bg-brand-hover text-white shadow-card',
  secondary:
    'bg-surface dark:bg-surface-dark text-ink dark:text-ink-dark border border-line dark:border-line-dark hover:border-brand hover:text-brand-strong dark:hover:text-brand-bright',
  ghost:
    'bg-transparent text-muted dark:text-muted-dark hover:bg-brand-soft dark:hover:bg-brand-soft-dark hover:text-brand-strong dark:hover:text-brand-bright',
  danger: 'bg-danger hover:bg-danger-hover text-white shadow-card',
  subtle:
    'bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright hover:bg-brand hover:text-white',
};

const sizeClasses: Record<ButtonSize, string> = {
  sm: 'text-xs px-3 py-2',
  md: 'text-sm px-4 py-2.5',
  lg: 'text-sm sm:text-base px-6 py-3',
};

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  isLoading?: boolean;
  fullWidth?: boolean;
  leadingIcon?: React.ReactNode;
  trailingIcon?: React.ReactNode;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      variant = 'primary',
      size = 'md',
      isLoading = false,
      fullWidth = false,
      leadingIcon,
      trailingIcon,
      className,
      children,
      disabled,
      type = 'button',
      ...rest
    },
    ref
  ) => {
    return (
      <button
        ref={ref}
        type={type}
        disabled={disabled || isLoading}
        className={cn(
          base,
          variantClasses[variant],
          sizeClasses[size],
          fullWidth && 'w-full',
          className
        )}
        {...rest}
      >
        {isLoading && (
          <span className="w-4 h-4 rounded-full border-2 border-current border-t-transparent animate-spin" />
        )}
        {!isLoading && leadingIcon}
        {children}
        {!isLoading && trailingIcon}
      </button>
    );
  }
);

Button.displayName = 'Button';

export default Button;
