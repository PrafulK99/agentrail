import { cn } from '../lib/utils';

const tones = {
  neutral: {
    track: 'stroke-[var(--color-border-control)]',
    arc: 'stroke-[var(--color-text-accent)]',
  },
  warning: {
    track: 'stroke-[var(--tone-warning-line)]',
    arc: 'stroke-[var(--tone-warning-ink)]',
  },
  // Follows the text colour, so it reads inside primary, inverse and loading
  // buttons alike.
  current: {
    track: 'stroke-current opacity-30',
    arc: 'stroke-current',
  },
} as const;

const sizes = {
  14: 'size-3.5',
  16: 'size-4',
  20: 'size-5',
  32: 'size-8',
} as const;

// A ring with a quarter arc turning on it; the stroke stays 2px at every size.
// Reduced motion stops the turn.
function Spinner({
  tone = 'neutral',
  size = 14,
  className,
}: {
  tone?: keyof typeof tones;
  size?: keyof typeof sizes;
  className?: string | undefined;
}) {
  return (
    <svg
      aria-hidden="true"
      data-slot="spinner"
      viewBox="0 0 14 14"
      fill="none"
      className={cn(
        'shrink-0 motion-safe:animate-spin',
        sizes[size],
        className,
      )}
    >
      <circle
        cx="7"
        cy="7"
        r="6"
        strokeWidth="2"
        vectorEffect="non-scaling-stroke"
        className={tones[tone].track}
      />
      <path
        d="M7 1a6 6 0 0 1 6 6"
        strokeWidth="2"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
        className={tones[tone].arc}
      />
    </svg>
  );
}

export { Spinner };
