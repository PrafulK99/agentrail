import type { LucideIcon } from 'lucide-react';

import { cn } from '../lib/utils';

const tones = {
  error: 'bg-[var(--tone-error-bg)] text-[var(--tone-error-ink)]',
  warning: 'bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]',
  info: 'bg-[var(--tone-info-bg)] text-[var(--tone-info-ink)]',
  success: 'bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]',
  neutral: 'bg-[var(--color-bg-highlight)] text-[var(--color-text-secondary)]',
} as const;

// A 28px square in a tone's soft fill with its 14px icon in the tone's ink,
// such as the failed cause in a root-cause list. Decorative: the row's text
// says what it means.
function ToneTile({
  tone,
  icon: Icon,
  className,
}: {
  tone: keyof typeof tones;
  icon: LucideIcon;
  className?: string | undefined;
}) {
  return (
    <span
      aria-hidden="true"
      data-slot="tone-tile"
      data-tone={tone}
      className={cn(
        'inline-flex size-7 shrink-0 items-center justify-center rounded-md',
        tones[tone],
        className,
      )}
    >
      <Icon className="size-3.5" />
    </span>
  );
}

export { ToneTile };
