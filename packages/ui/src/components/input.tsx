import * as React from 'react';
import { Search } from 'lucide-react';

import { cn } from '../lib/utils';

function Input({
  className,
  type,
  controlSize = 'default',
  warning = false,
  ...props
}: React.ComponentProps<'input'> & {
  controlSize?: 'default' | 'compact' | 'large';
  /** A value that is allowed but worth a second look; the hint says why. */
  warning?: boolean;
}) {
  const field = (
    <input
      type={type}
      data-slot="input"
      data-control-size={controlSize}
      data-warning={warning || undefined}
      className={cn(
        'flex h-10 w-full min-w-0 rounded-md border border-[var(--color-border-control)] bg-[var(--color-bg-canvas)] px-3 text-sm font-normal text-[var(--color-text-primary)] transition-colors outline-none file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-[var(--color-text-placeholder)] focus-visible:border-[var(--color-border-accent)] focus-visible:shadow-[0_0_0_3px_color-mix(in_srgb,var(--color-focus-ring)_12%,transparent)] disabled:cursor-not-allowed disabled:border-[var(--color-border-button)] disabled:bg-[var(--color-bg-disabled)] disabled:text-[var(--color-text-tertiary)] data-warning:border-[var(--color-border-warning)] aria-invalid:border-[var(--color-bg-danger-solid)] aria-invalid:focus-visible:border-[var(--color-bg-danger-solid)] aria-invalid:focus-visible:shadow-[0_0_0_3px_color-mix(in_srgb,var(--color-bg-danger-solid)_12%,transparent)]',
        controlSize === 'large' && 'h-13 px-4 text-[15px]',
        controlSize === 'compact' &&
          'h-8 border-[var(--color-border-button)] text-[13px]',
        type === 'search' && 'pl-8',
        className,
      )}
      {...props}
    />
  );
  if (type !== 'search') return field;
  return (
    <div className={cn('relative w-full min-w-0', className)}>
      <Search
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[var(--color-text-placeholder)]"
      />
      {field}
    </div>
  );
}

export { Input };
