import React from 'react';
import { cn } from '../../utils/cn';

export type ContainerWidth = 'narrow' | 'default' | 'wide';

const widthClasses: Record<ContainerWidth, string> = {
  narrow: 'max-w-[760px]',
  default: 'max-w-[1200px]',
  wide: 'max-w-[1440px]',
};

export interface ContainerProps extends React.HTMLAttributes<HTMLDivElement> {
  width?: ContainerWidth;
}

/** Bề ngang chuẩn + padding ngang nhất quán cho mọi trang. */
export const Container: React.FC<ContainerProps> = ({
  width = 'default',
  className,
  children,
  ...rest
}) => (
  <div
    className={cn('w-full mx-auto px-4 sm:px-6 lg:px-8', widthClasses[width], className)}
    {...rest}
  >
    {children}
  </div>
);

export interface PageShellProps extends ContainerProps {
  /** Khoảng đệm dọc chuẩn cho trang nội dung. */
  bleed?: boolean;
}

/** Bọc nội dung trang: Container + padding dọc chuẩn (trừ khi bleed). */
export const PageShell: React.FC<PageShellProps> = ({
  width = 'default',
  bleed = false,
  className,
  children,
  ...rest
}) => (
  <Container width={width} className={cn(!bleed && 'py-8 sm:py-10', className)} {...rest}>
    {children}
  </Container>
);

export default Container;
