import type { ComponentProps } from 'react';
import { cn } from '../lib/utils';

const VIEW = 16;
const STROKE = 2;
const RADIUS = (VIEW - STROKE) / 2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/**
 * How far something has got, from 0 to 1, as a ring that fits an icon slot.
 * Decorative: the caller says the same in words, such as a tooltip or count.
 */
export function ProgressRing({
  value,
  size = VIEW,
  className,
  ...props
}: Omit<ComponentProps<'svg'>, 'children'> & {
  value: number;
  size?: number;
}) {
  const filled = Math.min(1, Math.max(0, value)) * CIRCUMFERENCE;
  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${String(VIEW)} ${String(VIEW)}`}
      aria-hidden="true"
      data-slot="progress-ring"
      className={cn('shrink-0', className)}
      {...props}
    >
      <circle
        cx={VIEW / 2}
        cy={VIEW / 2}
        r={RADIUS}
        fill="none"
        stroke="var(--color-border-default)"
        strokeWidth={STROKE}
      />
      {/* A round cap draws even a zero-length dash, so at 0 there is none. */}
      {filled > 0 ? (
        <circle
          cx={VIEW / 2}
          cy={VIEW / 2}
          r={RADIUS}
          fill="none"
          stroke="var(--dot-success)"
          strokeWidth={STROKE}
          strokeLinecap="round"
          className="motion-safe:transition-[stroke-dasharray] motion-safe:duration-500 motion-reduce:transition-none"
          strokeDasharray={`${String(filled)} ${String(CIRCUMFERENCE)}`}
          transform={`rotate(-90 ${String(VIEW / 2)} ${String(VIEW / 2)})`}
        />
      ) : null}
    </svg>
  );
}
