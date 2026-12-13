import type { ReactNode } from 'react';

import { cn } from '../lib/utils';

const tones = {
  success: {
    pill: 'bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]',
    dot: 'bg-[var(--dot-success)]',
  },
  warning: {
    pill: 'bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]',
    dot: 'bg-[var(--dot-warning)]',
  },
  neutral: {
    pill: 'bg-[var(--badge-neutral-bg)] text-[var(--color-text-muted-strong)]',
    dot: 'bg-[var(--dot-neutral)]',
  },
  error: {
    pill: 'bg-[var(--tone-error-bg)] text-[var(--tone-error-ink)]',
    dot: 'bg-[var(--color-bg-danger-solid)]',
  },
} as const;

// A project's or placement's state: a dot and a word, such as Accepting.
function StatusPill({
  tone,
  children,
  className,
}: {
  tone: keyof typeof tones;
  children: ReactNode;
  className?: string | undefined;
}) {
  return (
    <span
      data-slot="status-pill"
      data-tone={tone}
      className={cn(
        'inline-flex h-6 w-fit shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs leading-4 font-medium whitespace-nowrap',
        tones[tone].pill,
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn('size-1.5 shrink-0 rounded-[3px]', tones[tone].dot)}
      />
      {children}
    </span>
  );
}

export { StatusPill };
