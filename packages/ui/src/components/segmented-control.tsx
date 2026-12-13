'use client';

import * as React from 'react';
import { ToggleGroup as ToggleGroupPrimitive } from 'radix-ui';

import { cn } from '../lib/utils';

/**
 * One of a few choices, all in view, and always one chosen: pressing the
 * chosen one again keeps it rather than leaving none.
 */
function SegmentedControl({
  className,
  value,
  onValueChange,
  ...props
}: Omit<
  React.ComponentProps<typeof ToggleGroupPrimitive.Root>,
  'type' | 'value' | 'defaultValue' | 'onValueChange'
> & {
  value: string;
  onValueChange: (value: string) => void;
}) {
  return (
    <ToggleGroupPrimitive.Root
      data-slot="segmented-control"
      type="single"
      value={value}
      onValueChange={(next) => {
        if (next) onValueChange(next);
      }}
      className={cn(
        'inline-flex w-fit flex-wrap items-center gap-1.5',
        className,
      )}
      {...props}
    />
  );
}

// A choice may carry how many things it would show, after its name.
function SegmentedControlItem({
  className,
  children,
  count,
  ...props
}: React.ComponentProps<typeof ToggleGroupPrimitive.Item> & {
  count?: number;
}) {
  return (
    <ToggleGroupPrimitive.Item
      data-slot="segmented-control-item"
      className={cn(
        'group/segment inline-flex h-7 cursor-pointer items-center rounded-md border border-[var(--color-border-button)] bg-[var(--color-bg-canvas)] px-[11px] text-xs leading-[17px] whitespace-nowrap text-[var(--color-text-primary)] transition-colors hover:bg-[var(--color-bg-highlight)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] data-[state=on]:border-[var(--color-bg-accent)] data-[state=on]:bg-[var(--color-bg-accent)] data-[state=on]:text-[var(--color-text-on-accent)]',
        className,
      )}
      {...props}
    >
      {children}
      {count === undefined ? null : (
        <span
          data-slot="segmented-control-count"
          className="ml-1.5 font-numeric text-xs leading-4 font-medium text-[var(--color-text-tertiary)] group-data-[state=on]/segment:text-[var(--color-text-on-accent-muted)]"
        >
          {count}
        </span>
      )}
    </ToggleGroupPrimitive.Item>
  );
}

export { SegmentedControl, SegmentedControlItem };
