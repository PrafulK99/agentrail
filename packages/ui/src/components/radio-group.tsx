'use client';

import * as React from 'react';
import { RadioGroup as RadioGroupPrimitive } from 'radix-ui';

import { cn } from '../lib/utils';

function RadioGroup({
  className,
  ...props
}: React.ComponentProps<typeof RadioGroupPrimitive.Root>) {
  return (
    <RadioGroupPrimitive.Root
      data-slot="radio-group"
      className={cn('grid gap-3', className)}
      {...props}
    />
  );
}

function RadioGroupItem({
  className,
  ...props
}: React.ComponentProps<typeof RadioGroupPrimitive.Item>) {
  return (
    <RadioGroupPrimitive.Item
      data-slot="radio-group-item"
      className={cn(
        'peer flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--color-border-default)] bg-[var(--color-bg-surface)] transition-colors outline-none focus-visible:border-[var(--color-border-strong)] focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-60 aria-invalid:border-[var(--color-border-danger)] data-[state=checked]:border-[var(--palette-fog-1000)] data-[state=checked]:bg-[var(--color-bg-subtle)] dark:data-[state=checked]:border-[var(--color-text-primary)] dark:data-[state=checked]:bg-[var(--color-bg-surface)]',
        className,
      )}
      {...props}
    >
      <RadioGroupPrimitive.Indicator
        data-slot="radio-group-indicator"
        className="flex items-center justify-center"
      >
        <span className="size-2 rounded-full bg-[var(--palette-fog-1000)] dark:bg-[var(--color-text-primary)]" />
      </RadioGroupPrimitive.Indicator>
    </RadioGroupPrimitive.Item>
  );
}

export { RadioGroup, RadioGroupItem };
