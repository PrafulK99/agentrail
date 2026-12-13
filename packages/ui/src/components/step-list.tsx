import type { ComponentProps, ReactNode } from 'react';
import { Check, X } from 'lucide-react';
import { cn } from '../lib/utils';
import { Spinner } from './spinner';

// Steps in the order they are taken, each done, under way, failed or not
// reached.
export function StepList({ className, ...props }: ComponentProps<'ol'>) {
  return <ol className={cn('flex flex-col gap-3', className)} {...props} />;
}

const STEP_STATES = {
  done: {
    item: undefined,
    mark: 'border-[var(--color-border-strong)] text-foreground',
  },
  current: {
    item: 'font-medium text-foreground',
    mark: 'border-[var(--color-border-strong)] text-foreground',
  },
  failed: {
    item: 'text-[var(--color-text-danger)]',
    mark: 'border-[var(--color-border-danger)]',
  },
  pending: {
    item: 'text-muted-foreground',
    mark: 'border-[var(--color-border-default)]',
  },
} as const;

export function StepItem({
  state,
  stateLabel,
  children,
}: {
  state: keyof typeof STEP_STATES;
  // How the step went, for those who cannot see its mark.
  stateLabel: string;
  children: ReactNode;
}) {
  return (
    <li className={cn('flex items-center gap-3', STEP_STATES[state].item)}>
      <span
        aria-hidden="true"
        className={cn(
          'flex size-5 shrink-0 items-center justify-center border',
          STEP_STATES[state].mark,
        )}
      >
        {state === 'done' ? <Check className="size-3" /> : null}
        {state === 'current' ? <Spinner className="size-3" /> : null}
        {state === 'failed' ? <X className="size-3" /> : null}
      </span>
      <span className="sr-only">{stateLabel}: </span>
      {children}
    </li>
  );
}
