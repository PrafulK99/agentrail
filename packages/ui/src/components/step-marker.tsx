import { Check } from 'lucide-react';

import { cn } from '../lib/utils';

// A setup step's number; it turns navy with a check once the step is done. The
// current step takes the accent border and a soft halo. `sm` is the 20px
// marker of a compact stepper.
function StepMarker({
  number,
  done = false,
  current = false,
  size = 'default',
  className,
}: {
  number: number;
  done?: boolean;
  current?: boolean;
  size?: 'default' | 'sm';
  className?: string | undefined;
}) {
  return (
    <span
      aria-hidden="true"
      data-slot="step-marker"
      data-done={done}
      data-current={current}
      data-size={size}
      className={cn(
        'flex shrink-0 items-center justify-center rounded-md border font-numeric font-medium',
        size === 'sm' ? 'size-5 text-xs leading-4' : 'size-8 text-sm leading-5',
        done
          ? 'border-[var(--color-bg-accent)] bg-[var(--color-bg-accent)] text-[var(--color-text-on-accent)]'
          : 'border-[var(--color-border-control)] bg-[var(--color-bg-canvas)] text-[var(--color-text-primary)]',
        current &&
          !done &&
          'border-[1.5px] border-[var(--color-border-accent)] shadow-[0_0_0_3px_color-mix(in_srgb,var(--color-focus-ring)_14%,transparent)]',
        className,
      )}
    >
      {done ? (
        <Check
          className={size === 'sm' ? 'size-3' : 'size-3.5'}
          strokeWidth={2.5}
        />
      ) : (
        number
      )}
    </span>
  );
}

export { StepMarker };
