import type { ReactNode } from 'react';

import { cn } from '../lib/utils';

// Three rising bars and a label; high is red, medium amber, low grey.
const levels = {
  high: {
    chip: 'bg-[var(--tone-error-bg)] text-[var(--tone-error-ink)]',
    bars: [
      'bg-[var(--color-bg-danger-solid)]',
      'bg-[var(--color-bg-danger-solid)]',
      'bg-[var(--color-bg-danger-solid)]',
    ],
  },
  medium: {
    chip: 'bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]',
    bars: [
      'bg-[var(--dot-warning)]',
      'bg-[var(--dot-warning)]',
      'bg-[var(--signal-medium-dim)]',
    ],
  },
  low: {
    chip: 'bg-[var(--badge-neutral-bg)] text-[var(--badge-neutral-ink)]',
    bars: [
      'bg-[var(--signal-low)]',
      'bg-[var(--signal-low-dim)]',
      'bg-[var(--signal-low-dim)]',
    ],
  },
} as const;

const barHeights = ['h-1.5', 'h-[9px]', 'h-3'] as const;

function ImpactChip({
  level,
  children,
  className,
}: {
  level: keyof typeof levels;
  children: ReactNode;
  className?: string | undefined;
}) {
  return (
    <span
      data-slot="impact-chip"
      className={cn(
        'inline-flex h-5 w-fit shrink-0 items-center gap-1.5 rounded-md px-2 text-xs leading-4 font-medium whitespace-nowrap',
        levels[level].chip,
        className,
      )}
    >
      <span aria-hidden="true" className="flex h-3 items-end gap-0.5">
        {barHeights.map((height, index) => (
          <span
            key={height}
            className={cn(
              'w-[3px] rounded-[1px]',
              height,
              levels[level].bars[index],
            )}
          />
        ))}
      </span>
      {children}
    </span>
  );
}

export { ImpactChip };
