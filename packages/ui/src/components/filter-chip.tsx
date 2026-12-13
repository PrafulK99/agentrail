'use client';

import type { ComponentProps, ReactNode } from 'react';
import { Toggle as TogglePrimitive } from 'radix-ui';

import { cn } from '../lib/utils';
import { Tooltip, TooltipContent, TooltipTrigger } from './tooltip';

// One of several filters that are each on or off; a chip that is on is filled.
//
// A chip that cannot be used says why in `reason`. A disabled button takes no
// focus or hover, so a focusable wrapper holds the reason, where a keyboard
// reaches it as well as a pointer.
export function FilterChip({
  className,
  children,
  count,
  reason,
  ...props
}: ComponentProps<typeof TogglePrimitive.Root> & {
  reason?: string;
  count?: ReactNode;
}) {
  const chip = (
    <TogglePrimitive.Root
      data-slot="filter-chip"
      className={cn(
        'group/chip inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-[var(--color-border-button)] bg-[var(--color-bg-canvas)] px-2.5 text-xs leading-4 font-normal whitespace-nowrap text-[var(--color-text-primary)] transition-colors hover:bg-[var(--color-bg-highlight)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] disabled:cursor-not-allowed disabled:opacity-50 data-[state=on]:border-[var(--color-bg-accent)] data-[state=on]:bg-[var(--color-bg-accent)] data-[state=on]:text-[var(--color-text-on-accent)]',
        className,
      )}
      {...props}
    >
      {children}
      {count === undefined || count === null ? null : (
        <span
          data-slot="filter-chip-count"
          className="font-numeric text-xs leading-4 font-medium text-[var(--color-text-tertiary)] group-data-[state=on]/chip:text-[var(--color-text-on-accent-muted)]"
        >
          {count}
        </span>
      )}
    </TogglePrimitive.Root>
  );
  if (reason === undefined) return chip;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          className="inline-flex focus-visible:outline-2 focus-visible:outline-ring"
        >
          {chip}
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">{reason}</TooltipContent>
    </Tooltip>
  );
}
