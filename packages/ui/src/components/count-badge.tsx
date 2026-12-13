import type { ComponentProps } from 'react';

import { cn } from '../lib/utils';

const variants = {
  default: 'bg-[var(--color-bg-soft)]',
  // The count on the selected row or tab.
  active: 'bg-[var(--color-bg-count-active)]',
} as const;

// A count chip: 20px high, at least 20px wide, Chakra Petch 12.
function CountBadge({
  className,
  variant = 'default',
  ...props
}: ComponentProps<'span'> & { variant?: keyof typeof variants }) {
  return (
    <span
      data-slot="count-badge"
      data-variant={variant}
      className={cn(
        'inline-flex h-5 min-w-5 items-center justify-center rounded-md px-1 font-numeric text-xs leading-none text-[var(--color-text-primary)]',
        variants[variant],
        className,
      )}
      {...props}
    />
  );
}

export { CountBadge };
