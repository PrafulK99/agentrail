import type { ComponentProps } from 'react';

import { cn } from '../lib/utils';
import { Progress } from './progress';

/**
 * One share as a large percentage over a bar, with what it measures and the
 * numbers behind it. A share that cannot be worked out (`null`) shows a dash
 * and an empty bar.
 */
export function Meter({
  value,
  label,
  detail,
  className,
  ...props
}: Omit<ComponentProps<'div'>, 'children'> & {
  /** A whole percentage from 0 to 100, or null. */
  value: number | null;
  label: string;
  detail: string;
}) {
  return (
    <div
      data-slot="meter"
      className={cn('flex flex-col items-center gap-2 text-center', className)}
      {...props}
    >
      <span className="font-mono text-3xl font-semibold tabular-nums">
        {value === null ? '—' : `${String(value)}%`}
      </span>
      <Progress
        value={value ?? 0}
        aria-label={label}
        className="h-1 rounded-none bg-muted [&>[data-slot=progress-indicator]]:rounded-none"
      />
      <span className="font-mono text-[11px] tracking-[0.12em] text-muted-foreground uppercase">
        {label}
      </span>
      <span className="text-xs text-muted-foreground">{detail}</span>
    </div>
  );
}
