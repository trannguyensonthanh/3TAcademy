import React from 'react';
import { cn } from '../../utils/cn';

const controlBase =
  'w-full rounded-xl bg-canvas dark:bg-canvas-dark text-ink dark:text-ink-dark border border-line dark:border-line-dark placeholder:text-faint ' +
  'transition-colors focus:outline-none focus:border-brand focus-visible:ring-2 focus-visible:ring-brand/30 ' +
  'disabled:opacity-60 disabled:cursor-not-allowed';

export interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  invalid?: boolean;
  leadingIcon?: React.ReactNode;
}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ invalid, leadingIcon, className, ...rest }, ref) => {
    if (leadingIcon) {
      return (
        <div className="relative">
          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-faint pointer-events-none">
            {leadingIcon}
          </span>
          <input
            ref={ref}
            className={cn(
              controlBase,
              'text-sm px-3.5 py-2.5 pl-10',
              invalid && 'border-danger focus:border-danger focus-visible:ring-danger/30',
              className
            )}
            {...rest}
          />
        </div>
      );
    }
    return (
      <input
        ref={ref}
        className={cn(
          controlBase,
          'text-sm px-3.5 py-2.5',
          invalid && 'border-danger focus:border-danger focus-visible:ring-danger/30',
          className
        )}
        {...rest}
      />
    );
  }
);
Input.displayName = 'Input';

export const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.TextareaHTMLAttributes<HTMLTextAreaElement> & { invalid?: boolean }
>(({ invalid, className, ...rest }, ref) => (
  <textarea
    ref={ref}
    className={cn(
      controlBase,
      'text-sm px-3.5 py-2.5 resize-y',
      invalid && 'border-danger focus:border-danger focus-visible:ring-danger/30',
      className
    )}
    {...rest}
  />
));
Textarea.displayName = 'Textarea';

export const Select = React.forwardRef<
  HTMLSelectElement,
  React.SelectHTMLAttributes<HTMLSelectElement> & { invalid?: boolean }
>(({ invalid, className, children, ...rest }, ref) => (
  <select
    ref={ref}
    className={cn(
      controlBase,
      'text-sm px-3.5 py-2.5 appearance-none',
      invalid && 'border-danger focus:border-danger focus-visible:ring-danger/30',
      className
    )}
    {...rest}
  >
    {children}
  </select>
));
Select.displayName = 'Select';

export default Input;
