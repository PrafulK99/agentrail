'use client';

import type { ComponentProps, CSSProperties } from 'react';
import { Slot } from 'radix-ui';

import { cn } from '../lib/utils';
import { Tooltip, TooltipContent, TooltipTrigger } from './tooltip';

const states = {
  pass: 'bg-[var(--chart-1)]',
  warn: 'bg-[var(--dot-warning)]',
  fail: 'bg-[var(--color-bg-danger-solid)]',
  none: 'bg-transparent shadow-[inset_0_0_0_1px_var(--color-border-strong)]',
} as const;

// The grid of 12px coverage cells, 4px apart.
function CoverageGrid({
  columns,
  className,
  style,
  ...props
}: ComponentProps<'div'> & { columns: number }) {
  return (
    <div
      data-slot="coverage-grid"
      className={cn('inline-grid gap-1', className)}
      style={
        {
          gridTemplateColumns: `repeat(${String(columns)}, 12px)`,
          ...style,
        } satisfies CSSProperties
      }
      {...props}
    />
  );
}

/**
 * One check in a coverage grid: passed, warning, failed or not checked. The
 * cell opens its check, so pass the link as the child with `asChild`; `label`
 * is its tooltip and accessible name.
 */
function CoverageCell({
  state,
  label,
  selected = false,
  asChild = false,
  className,
  ...props
}: ComponentProps<'button'> & {
  state: keyof typeof states;
  label: string;
  selected?: boolean;
  asChild?: boolean;
}) {
  const Comp = asChild ? Slot.Root : 'button';
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Comp
          data-slot="coverage-cell"
          data-coverage={state}
          aria-label={label}
          aria-current={selected || undefined}
          className={cn(
            'block size-3 rounded-[2px] outline-none hover:outline-2 hover:outline-offset-1 hover:outline-[var(--color-border-accent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]',
            states[state],
            selected &&
              'shadow-[0_0_0_2px_var(--color-bg-canvas),0_0_0_3.5px_var(--color-text-primary)]',
            className,
          )}
          {...props}
        />
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

export { CoverageCell, CoverageGrid };
