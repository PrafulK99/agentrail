'use client';

import * as React from 'react';
import { Checkbox as CheckboxPrimitive } from 'radix-ui';
import { CheckIcon, MinusIcon } from 'lucide-react';

import { cn } from '../lib/utils';

function Checkbox({
  className,
  ...props
}: React.ComponentProps<typeof CheckboxPrimitive.Root>) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        'group peer flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-xs)] border-[1.5px] border-[var(--color-border-checkbox)] bg-[var(--color-bg-canvas)] transition-colors outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] disabled:cursor-not-allowed disabled:opacity-60 data-[state=checked]:border-[var(--color-bg-accent)] data-[state=checked]:bg-[var(--color-bg-accent)] data-[state=checked]:text-[var(--color-text-on-accent)] data-[state=indeterminate]:border-[var(--color-bg-accent)] data-[state=indeterminate]:bg-[var(--color-bg-accent)] data-[state=indeterminate]:text-[var(--color-text-on-accent)]',
        className,
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator
        data-slot="checkbox-indicator"
        className="grid place-content-center text-current transition-none [&>svg]:size-3.5"
      >
        <CheckIcon
          strokeWidth={2.5}
          className="group-data-[state=indeterminate]:hidden"
        />
        <MinusIcon
          strokeWidth={2.5}
          className="hidden group-data-[state=indeterminate]:block"
        />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
}

export { Checkbox };
