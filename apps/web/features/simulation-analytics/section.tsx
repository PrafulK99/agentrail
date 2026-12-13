import type { ReactNode } from 'react';
import type { SimulationAnalyticsMeasure } from '@agentrail/contracts';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from '@agentrail/ui/components/card';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { EmptyState } from '@agentrail/ui/components/empty-state';
import { cn } from '@agentrail/ui/lib/utils';
import { analyticsScreenCopy as copy } from './screen-copy';
import { aboutLabel, tooltips } from '../../copy/tooltips';

/** One section of the page: its question or answer as the heading, an optional subtitle or short meta line, and optional tooltip. */
export function Section({
  title,
  subtitle,
  hint,
  meta,
  action,
  variant = 'card',
  id,
  className,
  children,
}: {
  title: string;
  /** A calm muted line under the heading, when the section explains itself inline. */
  subtitle?: string | undefined;
  hint?: string | undefined;
  /** A short muted count beside the title. */
  meta?: string | undefined;
  action?: ReactNode;
  /** In its own bordered card, or straight on the page under its heading. */
  variant?: 'card' | 'plain';
  id?: string;
  className?: string;
  children: ReactNode;
}) {
  const heading = (
    <div className="flex min-w-0 flex-col gap-0.5">
      <div className="flex min-w-0 items-baseline gap-2">
        <span className="flex items-center gap-1.5 self-center">
          <h2 className="text-sm leading-snug font-semibold">{title}</h2>
          {hint ? <InfoTip label={aboutLabel(title)}>{hint}</InfoTip> : null}
        </span>
        {meta ? (
          <span className="text-xs text-muted-foreground tabular-nums">
            {meta}
          </span>
        ) : null}
      </div>
      {subtitle ? (
        <p className="text-xs font-normal text-muted-foreground">{subtitle}</p>
      ) : null}
    </div>
  );
  if (variant === 'plain')
    return (
      <section
        id={id}
        aria-label={title}
        className={cn('flex min-w-0 scroll-mt-24 flex-col gap-3', className)}
      >
        <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-1">
          {heading}
          {action}
        </div>
        {children}
      </section>
    );
  return (
    <Card id={id} size="sm" className={cn('min-w-0 scroll-mt-24', className)}>
      <CardHeader className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <CardTitle>{heading}</CardTitle>
        {action}
      </CardHeader>
      {/* A table is the card's own rows: no second border inside the card,
          edge to edge, its header on the card's fill. */}
      <CardContent className="flex flex-col gap-3 [&>[data-slot=table-container]]:-mx-(--card-spacing) [&>[data-slot=table-container]]:w-auto [&>[data-slot=table-container]]:rounded-none [&>[data-slot=table-container]]:border-0 [&>[data-slot=table-container]_thead]:bg-transparent">
        {children}
      </CardContent>
    </Card>
  );
}

/** A label with its explanation beside it. */
export function Label({ text, hint }: { text: string; hint: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      {text}
      <InfoTip label={aboutLabel(text)}>{hint}</InfoTip>
    </span>
  );
}

/**
 * A rate as a reader should see it: the percentage with its counts when
 * there are enough runs; only the counts while there are not; and a
 * sentence, never a zero, when nothing was counted.
 */
export function RateValue({
  measure,
  size = 'sm',
  counts = true,
  onOpen,
}: {
  measure: SimulationAnalyticsMeasure;
  size?: 'lg' | 'sm';
  /** Under the percentage: "c of n reached runs", only "c of n" in a table cell, or nothing. */
  counts?: boolean | 'short';
  /** Makes the number open the runs behind it. */
  onOpen?: () => void;
}) {
  const big = size === 'lg' ? 'text-3xl' : 'text-sm';
  const { showed, runs } = measure.pooled;
  const number = (text: string) =>
    onOpen ? (
      <button
        type="button"
        onClick={onOpen}
        className={cn(
          big,
          'self-start font-semibold tabular-nums hover:underline',
        )}
      >
        {text}
      </button>
    ) : (
      <span className={cn(big, 'font-semibold tabular-nums')}>{text}</span>
    );
  if (measure.rate === null || runs === 0)
    return (
      <span
        className={cn(big, 'font-semibold text-muted-foreground tabular-nums')}
      >
        —
      </span>
    );
  if (!measure.enoughRuns)
    return (
      <span className="flex flex-col">
        {number(copy.runs(showed, runs))}
        <span className="text-xs text-muted-foreground">
          <Label
            text={copy.notEnough}
            hint={tooltips.analytics.notEnoughRuns}
          />
        </span>
      </span>
    );
  return (
    <span className="flex flex-col">
      {number(copy.pct(measure.rate))}
      {counts ? (
        <span className="text-xs text-muted-foreground tabular-nums">
          {counts === 'short'
            ? copy.countsOf(showed, runs)
            : copy.doneOfReached(showed, runs)}
        </span>
      ) : null}
    </span>
  );
}

/** A section with nothing to show yet: a compact notice inside its card, never a zero. */
export function SectionEmpty({
  title,
  description,
  illustration,
}: {
  title: string;
  description?: string;
  illustration?: ReactNode;
}) {
  return (
    <EmptyState
      className="py-8"
      title={title}
      {...(description ? { description } : {})}
      {...(illustration ? { illustration } : {})}
    />
  );
}
