import type { ComponentProps } from 'react';
import { cn } from '../lib/utils';
import { Tooltip, TooltipContent, TooltipTrigger } from './tooltip';

// Fixed part colours: neutral and terminal scenes, an error, a warning.
const PART_TONES = {
  neutral: 'bg-[var(--dot-neutral)]',
  terminal: 'bg-[var(--badge-neutral-ink)]',
  error: 'bg-[var(--color-bg-danger-solid)]',
  warning: 'bg-[var(--dot-warning)]',
} as const;

export interface StackedBarPart {
  label: string;
  value: number;
  /** Shown in a tooltip over the part; the label when absent. */
  title?: string;
  /** A fixed colour instead of the part's chart colour. */
  tone?: keyof typeof PART_TONES;
}

// The chart palette in order; a sixth part starts it again.
const PART_COLORS = [
  'bg-chart-1',
  'bg-chart-2',
  'bg-chart-3',
  'bg-chart-4',
  'bg-chart-5',
] as const;

/**
 * The background class of the part at `index`, so a caller can mark its own
 * rows with the colour of their part.
 */
export function stackedBarColor(index: number) {
  return PART_COLORS[index % PART_COLORS.length];
}

/**
 * One thin horizontal bar split into parts by their share of the whole, with a
 * 2px gap between parts. The
 * bar is one image named by `label`, which should list every part, so a
 * screen reader or keyboard reaches every part through it; pointing at a part
 * names it in a tooltip.
 */
export function StackedBar({
  parts,
  label,
  className,
  ...props
}: Omit<ComponentProps<'div'>, 'children'> & {
  parts: readonly StackedBarPart[];
  label: string;
}) {
  const total = parts.reduce((sum, part) => sum + part.value, 0);
  return (
    <div
      data-slot="stacked-bar"
      role="img"
      aria-label={label}
      className={cn(
        'flex h-1.5 w-full gap-0.5 overflow-hidden',
        total === 0 && 'rounded-[2px] bg-muted',
        className,
      )}
      {...props}
    >
      {parts.map((part, index) =>
        part.value > 0 ? (
          <Tooltip key={part.label}>
            <TooltipTrigger asChild>
              <span
                className={cn(
                  'h-full min-w-0 basis-0 rounded-[2px]',
                  part.tone ? PART_TONES[part.tone] : stackedBarColor(index),
                )}
                style={{ flexGrow: part.value }}
              />
            </TooltipTrigger>
            <TooltipContent>{part.title ?? part.label}</TooltipContent>
          </Tooltip>
        ) : null,
      )}
    </div>
  );
}
