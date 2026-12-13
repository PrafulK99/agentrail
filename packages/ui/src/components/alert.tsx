import type { ComponentProps, ReactNode } from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { XIcon } from 'lucide-react';

import { cn } from '../lib/utils';
import { Button } from './button';

const alertCopy = { dismiss: 'Dismiss' } as const;

// The trailing column holds the actions and the dismiss, right-aligned on the
// first line.
const alertVariants = cva(
  'group/alert grid w-full gap-1 rounded-md border py-2.5 pr-3.5 pl-3 text-[13px] leading-[18px] has-[>svg]:grid-cols-[auto_1fr] has-[>svg]:gap-x-2.5 has-[>[data-slot=alert-actions]]:grid-cols-[1fr_auto] has-[>[data-slot=alert-actions]]:gap-x-3 has-[>svg]:has-[>[data-slot=alert-actions]]:grid-cols-[auto_1fr_auto] [&>svg]:row-span-2 [&>svg]:size-4 [&>svg]:translate-y-px [&_a]:font-semibold [&_a]:underline [&_button]:font-semibold',
  {
    variants: {
      variant: {
        error:
          'border-[var(--tone-error-line)] bg-[var(--tone-error-bg)] text-[var(--tone-error-ink)]',
        warning:
          'border-[var(--tone-warning-line)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]',
        info: 'border-[var(--tone-info-line)] bg-[var(--tone-info-bg)] text-[var(--tone-info-ink)]',
        success:
          'border-[var(--tone-success-line)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]',
        neutral:
          'border-[var(--color-border-default)] bg-[var(--color-bg-subtle)] text-[var(--color-text-secondary)]',
      },
    },
    defaultVariants: { variant: 'info' },
  },
);

export function Alert({
  className,
  variant,
  action,
  onDismiss,
  dismissLabel = alertCopy.dismiss,
  children,
  ...props
}: ComponentProps<'div'> &
  VariantProps<typeof alertVariants> & {
    /** One or two actions, right-aligned on the alert's first line. */
    action?: ReactNode;
    /** Shows a dismiss button at the end. */
    onDismiss?: () => void;
    dismissLabel?: string;
  }) {
  return (
    <div
      role="alert"
      data-slot="alert"
      className={cn(alertVariants({ variant }), className)}
      {...props}
    >
      {children}
      {action || onDismiss ? (
        <div
          data-slot="alert-actions"
          className="col-start-[-2] row-span-2 row-start-1 flex items-center gap-2 self-center justify-self-end"
        >
          {action}
          {onDismiss ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="text-current hover:text-current"
              onClick={onDismiss}
            >
              <XIcon aria-hidden="true" />
              <span className="sr-only">{dismissLabel}</span>
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
export function AlertTitle({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="alert-title"
      className={cn(
        'font-medium group-has-[>svg]/alert:col-start-2',
        className,
      )}
      {...props}
    />
  );
}
export function AlertDescription({
  className,
  ...props
}: ComponentProps<'div'>) {
  return (
    <div
      data-slot="alert-description"
      className={cn(
        'flex flex-col gap-3 leading-relaxed group-has-[>svg]/alert:col-start-2',
        className,
      )}
      {...props}
    />
  );
}
