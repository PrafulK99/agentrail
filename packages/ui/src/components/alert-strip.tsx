import type { ComponentProps, ReactNode } from 'react';
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  XIcon,
  type LucideIcon,
} from 'lucide-react';
import { Slot } from 'radix-ui';

import { cn } from '../lib/utils';
import { Button } from './button';
import { ToneTile } from './tone-tile';

const alertStripCopy = {
  previous: 'Previous notice',
  next: 'Next notice',
  dismiss: 'Dismiss',
  position: (index: number, total: number) =>
    `${String(index + 1)} / ${String(total)}`,
} as const;

type AlertStripLabels = {
  previous: string;
  next: string;
  dismiss: string;
  position: (index: number, total: number) => string;
};

/**
 * One notice at the top of a page: the severity tile, a bold headline and a
 * muted detail, then, when there are several notices, a "‹ 1 / 4 ›" pager,
 * a rule, the actions and a dismiss. The caller owns which notice shows,
 * the paging and what dismissing means.
 */
function AlertStrip({
  tone,
  icon,
  title,
  detail,
  index,
  total,
  onPrevious,
  onNext,
  actions,
  onDismiss,
  labels = alertStripCopy,
  className,
  ...props
}: Omit<ComponentProps<'div'>, 'title' | 'children'> & {
  tone: ComponentProps<typeof ToneTile>['tone'];
  icon: LucideIcon;
  title: string;
  detail?: string;
  /** The shown notice's place among `total`; the pager shows from two. */
  index: number;
  total: number;
  onPrevious: () => void;
  onNext: () => void;
  /** AlertStripAction buttons, such as Ask Coon and the notice's link. */
  actions?: ReactNode;
  onDismiss: () => void;
  labels?: AlertStripLabels;
}) {
  return (
    <div
      data-slot="alert-strip"
      data-tone={tone}
      className={cn(
        'flex h-12 w-full min-w-0 shrink-0 items-center gap-3 rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-bg-canvas)] pr-2 pl-3 text-[13px] leading-[18px]',
        className,
      )}
      {...props}
    >
      <ToneTile tone={tone} icon={icon} />
      <p className="flex min-w-0 flex-1 items-baseline gap-2.5">
        <span className="shrink-0 font-semibold text-[var(--color-text-primary)]">
          {title}
        </span>
        {detail ? (
          <span className="min-w-0 truncate text-[var(--color-text-secondary)]">
            {detail}
          </span>
        ) : null}
      </p>
      {total > 1 ? (
        <div data-slot="alert-strip-pager" className="flex items-center">
          {/* Paging changes the notice in place, so a screen reader hears
              the new headline and where it is in the set. */}
          <span
            aria-live="polite"
            data-slot="alert-strip-announcement"
            className="sr-only"
          >
            {`${title}, ${labels.position(index, total)}`}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={onPrevious}
          >
            <ChevronLeft aria-hidden="true" />
            <span className="sr-only">{labels.previous}</span>
          </Button>
          <span
            aria-hidden="true"
            className="min-w-8 text-center font-numeric text-xs text-[var(--color-text-tertiary)] tabular-nums"
          >
            {labels.position(index, total)}
          </span>
          <Button type="button" variant="ghost" size="icon-xs" onClick={onNext}>
            <ChevronRight aria-hidden="true" />
            <span className="sr-only">{labels.next}</span>
          </Button>
        </div>
      ) : null}
      {actions ? (
        <>
          <span
            aria-hidden="true"
            className="h-5 w-px shrink-0 bg-[var(--color-border-subtle)]"
          />
          <div className="flex shrink-0 items-center gap-1">{actions}</div>
        </>
      ) : null}
      <Button type="button" variant="ghost" size="icon-xs" onClick={onDismiss}>
        <XIcon aria-hidden="true" />
        <span className="sr-only">{labels.dismiss}</span>
      </Button>
    </div>
  );
}

// A text action in the strip. `arrow` adds the trailing arrow of a link that
// goes somewhere; with `asChild` it is the link passed in.
function AlertStripAction({
  children,
  arrow = false,
  className,
  ...props
}: ComponentProps<typeof Button> & { arrow?: boolean }) {
  return (
    <Button
      variant="ghost"
      size="compact"
      className={cn('font-medium text-[var(--color-text-primary)]', className)}
      {...props}
    >
      <Slot.Slottable>{children}</Slot.Slottable>
      {arrow ? <ArrowRight aria-hidden="true" /> : null}
    </Button>
  );
}

export { AlertStrip, AlertStripAction };
