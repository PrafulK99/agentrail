import type { ComponentProps } from 'react';
import { cn } from '../lib/utils';

/**
 * The rule between facts on one line. A text dot sits on the baseline and
 * reads as a period; this span stays centered with the line.
 */
export function MetaSeparator({ className, ...props }: ComponentProps<'span'>) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-block h-3 w-px shrink-0 self-center bg-[var(--color-text-tertiary)] align-middle',
        className,
      )}
      {...props}
    />
  );
}
