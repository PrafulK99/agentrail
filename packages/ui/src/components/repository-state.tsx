import type { ReactNode } from 'react';

import { cn } from '../lib/utils';
import { Spinner } from './spinner';

const states = {
  ready: {
    text: 'text-[var(--tone-success-ink)]',
    dot: 'bg-[var(--dot-success)]',
  },
  preparing: { text: 'text-[var(--tone-warning-ink)]', dot: undefined },
  failed: {
    text: 'text-[var(--tone-error-ink)]',
    dot: 'bg-[var(--color-bg-danger-solid)]',
  },
  'access-lost': {
    text: 'text-[var(--tone-warning-ink)]',
    dot: 'bg-[var(--dot-warning)]',
  },
} as const;

// A repository's state in a line of text: a dot (a spinner while preparing),
// the state, and the action that recovers it when there is one.
function RepositoryState({
  state,
  children,
  action,
  className,
}: {
  state: keyof typeof states;
  children: ReactNode;
  action?: ReactNode;
  className?: string | undefined;
}) {
  const dot = states[state].dot;
  return (
    <span
      data-slot="repository-state"
      className={cn(
        'inline-flex items-center gap-1.5 text-[13px] leading-[18px] font-medium whitespace-nowrap',
        className,
      )}
    >
      {dot ? (
        <span aria-hidden="true" className={cn('size-1.5 rounded-full', dot)} />
      ) : (
        <Spinner tone="warning" className="size-[13px]" />
      )}
      <span className={states[state].text}>{children}</span>
      {action ? (
        <span className="text-[var(--color-text-primary)] underline">
          {action}
        </span>
      ) : null}
    </span>
  );
}

export { RepositoryState };
