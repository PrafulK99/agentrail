'use client';

import * as React from 'react';
import { Progress as ProgressPrimitive } from 'radix-ui';

import { cn } from '../lib/utils';

const tones = {
  you: 'bg-[var(--color-tab-indicator)]',
  competitor: 'bg-[var(--color-progress-competitor)]',
  low: 'bg-[var(--color-bg-danger-solid)]',
  warning: 'bg-[var(--dot-warning)]',
  success: 'bg-[var(--dot-success)]',
} as const;

const sizes = {
  xs: 'h-[3px]',
  sm: 'h-1',
  md: 'h-1.5',
  lg: 'h-2.5',
} as const;

// A bar 3, 4, 6 (default) or 10px high. "You" is the workspace's own share,
// "competitor" a rival's, and "low" a value that needs attention; warning and
// success colour a KPI such as "Light" or "Strong". The value reaches the
// root, so a screen reader hears it as `aria-valuenow`.
function Progress({
  className,
  value,
  tone = 'you',
  size = 'md',
  ...props
}: React.ComponentProps<typeof ProgressPrimitive.Root> & {
  tone?: keyof typeof tones;
  size?: keyof typeof sizes;
}) {
  return (
    <ProgressPrimitive.Root
      data-slot="progress"
      data-size={size}
      value={value}
      className={cn(
        'relative w-full overflow-hidden rounded-[2px] bg-[var(--color-bg-surface-2)]',
        sizes[size],
        className,
      )}
      {...props}
    >
      <ProgressPrimitive.Indicator
        data-slot="progress-indicator"
        className={cn(
          'h-full w-full flex-1 rounded-[2px] transition-all motion-reduce:transition-none',
          tones[tone],
        )}
        style={{ transform: `translateX(-${100 - (value || 0)}%)` }}
      />
    </ProgressPrimitive.Root>
  );
}

export { Progress };
