import React, { useEffect } from 'react';
import { X } from 'lucide-react';
import { cn } from '../../utils/cn';

export type ModalSize = 'sm' | 'md' | 'lg' | 'xl';

const sizeClasses: Record<ModalSize, string> = {
  sm: 'max-w-sm',
  md: 'max-w-lg',
  lg: 'max-w-2xl',
  xl: 'max-w-4xl',
};

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  title?: React.ReactNode;
  description?: React.ReactNode;
  size?: ModalSize;
  /** Căn trên (cho command palette) thay vì giữa. */
  align?: 'center' | 'top';
  showClose?: boolean;
  footer?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}

export const Modal: React.FC<ModalProps> = ({
  open,
  onClose,
  title,
  description,
  size = 'md',
  align = 'center',
  showClose = true,
  footer,
  className,
  children,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className={cn(
        'fixed inset-0 z-50 flex justify-center p-4 bg-slate-900/50 backdrop-blur-sm',
        align === 'center' ? 'items-center' : 'items-start pt-[12vh]'
      )}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
    >
      <div
        className={cn(
          'w-full bg-surface dark:bg-surface-dark border border-line dark:border-line-dark rounded-2xl shadow-overlay flex flex-col max-h-[85vh] overflow-hidden',
          sizeClasses[size],
          className
        )}
      >
        {(title || showClose) && (
          <div className="flex items-start justify-between gap-4 px-6 pt-5 pb-4 border-b border-line dark:border-line-dark">
            <div className="space-y-1 min-w-0">
              {title && <h2 className="text-lg font-bold text-ink dark:text-ink-dark">{title}</h2>}
              {description && <p className="text-sm text-muted dark:text-muted-dark">{description}</p>}
            </div>
            {showClose && (
              <button
                type="button"
                onClick={onClose}
                aria-label="Đóng"
                className="shrink-0 w-8 h-8 inline-flex items-center justify-center rounded-lg text-muted dark:text-muted-dark hover:bg-brand-soft dark:hover:bg-brand-soft-dark hover:text-brand-strong dark:hover:text-brand-bright transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        )}
        <div className="flex-1 overflow-y-auto px-6 py-5">{children}</div>
        {footer && (
          <div className="px-6 py-4 border-t border-line dark:border-line-dark bg-canvas dark:bg-surface-muted-dark">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
};

export default Modal;
