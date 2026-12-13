import * as React from 'react';

import { cn } from '../lib/utils';

function Textarea({ className, ...props }: React.ComponentProps<'textarea'>) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        'flex field-sizing-content min-h-[85px] w-full rounded-md border border-[var(--color-border-control)] bg-[var(--color-bg-canvas)] px-3 py-[11px] text-sm leading-5 text-[var(--color-text-primary)] transition-colors outline-none placeholder:text-[var(--color-text-placeholder)] focus-visible:border-[var(--color-border-accent)] disabled:cursor-not-allowed disabled:border-[var(--color-border-button)] disabled:bg-[var(--color-bg-disabled)] disabled:text-[var(--color-text-tertiary)] aria-invalid:border-[var(--color-bg-danger-solid)]',
        className,
      )}
      {...props}
    />
  );
}

export { Textarea };
