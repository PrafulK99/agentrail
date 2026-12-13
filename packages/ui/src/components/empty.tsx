import type { ComponentProps } from 'react';
import { cn } from '../lib/utils';

export function Empty({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="empty"
      className={cn(
        'flex w-full min-w-0 flex-col items-center justify-center gap-2 p-6 text-center',
        className,
      )}
      {...props}
    />
  );
}
export function EmptyHeader({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="empty-header"
      className={cn('flex max-w-sm flex-col items-center gap-2', className)}
      {...props}
    />
  );
}
export function EmptyMedia({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="empty-media"
      className={cn(
        'flex size-10 items-center justify-center rounded-md bg-muted text-foreground [&_svg]:size-5',
        className,
      )}
      {...props}
    />
  );
}
export function EmptyTitle({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="empty-title"
      className={cn('text-sm font-medium text-foreground', className)}
      {...props}
    />
  );
}
export function EmptyDescription({
  className,
  ...props
}: ComponentProps<'div'>) {
  return (
    <div
      data-slot="empty-description"
      className={cn(
        'text-sm leading-5 text-[var(--color-text-tertiary)]',
        className,
      )}
      {...props}
    />
  );
}
export function EmptyContent({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="empty-content"
      className={cn(
        'flex max-w-sm flex-wrap justify-center gap-3 pt-1',
        className,
      )}
      {...props}
    />
  );
}
