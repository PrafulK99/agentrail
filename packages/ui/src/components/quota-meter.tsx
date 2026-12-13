import type { ComponentProps } from 'react';

import { cn } from '../lib/utils';

type QuotaTone = 'normal' | 'warning' | 'exceeded';

const WARNING_SHARE = 0.8;

/**
 * The one threshold rule for a usage quota: no limit is normal, a used-up or
 * zero limit is exceeded, and 80% or more of the limit is a warning.
 */
function quotaToneOf(used: number, limit: number | null): QuotaTone {
  if (limit === null) return 'normal';
  if (limit === 0 || used >= limit) return 'exceeded';
  if (used / limit >= WARNING_SHARE) return 'warning';
  return 'normal';
}

const fillTones = {
  normal: 'bg-[var(--color-text-primary)]',
  warning: 'bg-[var(--dot-warning)]',
  exceeded: 'bg-[var(--color-bg-danger-solid)]',
} as const satisfies Record<QuotaTone, string>;

// The share of the limit that is used, from 0 to 1. A limit of zero is already
// used up.
function usedShare(used: number, limit: number): number {
  if (limit <= 0) return 1;
  return Math.min(Math.max(used / limit, 0), 1);
}

type QuotaMeterProps = Omit<ComponentProps<'div'>, 'children' | 'role'> & {
  used: number;
  limit: number;
  /** What the quota measures, read out by assistive technology. */
  'aria-label': string;
};

/**
 * A row of vertical ticks for the top bar. The share of the limit that is used
 * lights that share of the `slots` ticks, in the colour of the quota's tone.
 */
function QuotaTicks({
  used,
  limit,
  slots = 10,
  className,
  ...props
}: QuotaMeterProps & {
  /** How many ticks make up the whole limit. */
  slots?: number;
}) {
  const tone = quotaToneOf(used, limit);
  const filled = Math.round(usedShare(used, limit) * slots);

  return (
    <div
      data-slot="quota-ticks"
      data-tone={tone}
      role="progressbar"
      aria-valuenow={Math.min(Math.max(used, 0), limit)}
      aria-valuemin={0}
      aria-valuemax={limit}
      className={cn('flex items-center gap-[3px]', className)}
      {...props}
    >
      {Array.from({ length: slots }, (_, index) => (
        <span
          key={index}
          aria-hidden="true"
          className={cn(
            'h-3 w-[5px] rounded-[1px]',
            index < filled ? fillTones[tone] : 'bg-[var(--color-border-input)]',
          )}
        />
      ))}
    </div>
  );
}

/**
 * A horizontal 6px bar for a metric block. The share of the limit that is used
 * fills the bar, in the colour of the quota's tone.
 */
function QuotaBar({ used, limit, className, ...props }: QuotaMeterProps) {
  const tone = quotaToneOf(used, limit);

  return (
    <div
      data-slot="quota-bar"
      data-tone={tone}
      role="progressbar"
      aria-valuenow={Math.min(Math.max(used, 0), limit)}
      aria-valuemin={0}
      aria-valuemax={limit}
      className={cn(
        'h-1.5 w-full overflow-hidden rounded-[2px] bg-[var(--color-border-input)]',
        className,
      )}
      {...props}
    >
      <div
        className={cn(
          'h-full rounded-[2px] transition-[width] motion-reduce:transition-none',
          fillTones[tone],
        )}
        style={{ width: `${String(usedShare(used, limit) * 100)}%` }}
      />
    </div>
  );
}

export { QuotaBar, QuotaTicks, quotaToneOf };
export type { QuotaTone };
