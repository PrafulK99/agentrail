'use client';

import { useSyncExternalStore, type ComponentProps } from 'react';
import { CornerDownLeft } from 'lucide-react';

import { cn } from '../lib/utils';

const kbdTones = {
  default:
    'border-[var(--color-border-button)] bg-[var(--color-bg-canvas)] text-[var(--color-text-muted-strong)]',
  // On navy and stage surfaces, and inside a primary button.
  inverse:
    'border-[color-mix(in_srgb,var(--color-text-on-accent)_25%,transparent)] bg-[color-mix(in_srgb,var(--color-text-on-accent)_8%,transparent)] text-[var(--color-text-on-accent)]',
} as const;

// A keyboard hint, such as ⌘K. A single character (J, K) is a 20px square.
function Kbd({
  className,
  tone = 'default',
  children,
  ...props
}: ComponentProps<'kbd'> & { tone?: keyof typeof kbdTones }) {
  const single = typeof children === 'string' && [...children].length === 1;
  return (
    <kbd
      data-slot="kbd"
      data-tone={tone}
      className={cn(
        'inline-flex h-5 shrink-0 items-center justify-center rounded-md border px-1.5 font-numeric text-xs leading-4 font-medium',
        kbdTones[tone],
        single && 'w-5 px-0',
        className,
      )}
      {...props}
    >
      {children}
    </kbd>
  );
}

function subscribe() {
  return () => undefined;
}

function commandModifier() {
  return /Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘' : 'Ctrl';
}

// The dialog primary action: Command on Apple platforms, Control elsewhere.
function SubmitKbd({ className }: { className?: string | undefined }) {
  const modifier = useSyncExternalStore(
    subscribe,
    commandModifier,
    () => 'Ctrl',
  );
  const label = modifier === '⌘' ? 'Command Enter' : 'Control Enter';
  return (
    <Kbd
      tone="inverse"
      className={cn('h-4 gap-0.5 px-1 text-current', className)}
    >
      <span className="sr-only">{label}</span>
      <span aria-hidden="true">{modifier}</span>
      <CornerDownLeft aria-hidden="true" className="size-2.5" />
    </Kbd>
  );
}

export { Kbd, SubmitKbd };
