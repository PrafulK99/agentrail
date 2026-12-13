import { cn } from '../lib/utils';

/**
 * A few values over time as one small line, on the first chart colour. A
 * null value leaves a gap: a period with nothing to count is not a zero.
 * Decorative beside the number it summarises, so the caller's `label`
 * carries what it shows for a screen reader.
 */
export function Sparkline({
  values,
  label,
  width = 80,
  height = 22,
  className,
}: {
  values: readonly (number | null)[];
  label: string;
  width?: number;
  height?: number;
  className?: string | undefined;
}) {
  const present = values.filter((value): value is number => value !== null);
  if (present.length === 0) return null;
  const low = Math.min(...present);
  const high = Math.max(...present);
  const span = high - low;
  const step = values.length > 1 ? width / (values.length - 1) : 0;
  const pad = 3;
  const y = (value: number) =>
    span === 0
      ? height / 2
      : pad + (1 - (value - low) / span) * (height - pad * 2);
  // Consecutive values form one line; a null ends it.
  const runs: { x: number; y: number }[][] = [];
  let current: { x: number; y: number }[] = [];
  values.forEach((value, index) => {
    if (value === null) {
      if (current.length > 0) runs.push(current);
      current = [];
      return;
    }
    current.push({ x: index * step, y: y(value) });
  });
  if (current.length > 0) runs.push(current);
  const last = runs.at(-1)?.at(-1);
  return (
    <svg
      role="img"
      aria-label={label}
      width={width}
      height={height}
      viewBox={`-2 0 ${String(width + 4)} ${String(height)}`}
      className={cn('shrink-0 overflow-visible', className)}
    >
      {runs.map((run) =>
        run.length === 1 ? null : (
          <polyline
            key={`${String(run[0]?.x)}`}
            points={run
              .map((point) => `${String(point.x)},${String(point.y)}`)
              .join(' ')}
            fill="none"
            stroke="var(--chart-1)"
            strokeWidth={1.6}
          />
        ),
      )}
      {runs
        .filter((run) => run.length === 1)
        .map((run) => (
          <circle
            key={`dot-${String(run[0]?.x)}`}
            cx={run[0]?.x}
            cy={run[0]?.y}
            r={1.8}
            fill="var(--chart-1)"
          />
        ))}
      {last ? (
        <circle cx={last.x} cy={last.y} r={2.2} fill="var(--chart-1)" />
      ) : null}
    </svg>
  );
}
