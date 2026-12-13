import type { SimulationAnalyticsMeasure } from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { cn } from '@agentrail/ui/lib/utils';
import type { Share } from './measures';
import { analyticsScreenCopy as copy } from './screen-copy';

/** A measure as a share: its rate with the runs behind it; null when nothing was counted. */
export function shareOf(measure: SimulationAnalyticsMeasure): Share | null {
  const rate = measure.rate ?? measure.pooled.rate;
  if (rate === null || measure.pooled.runs === 0) return null;
  return {
    showed: measure.pooled.showed,
    runs: measure.pooled.runs,
    rate,
    enoughRuns: measure.enoughRuns,
  };
}

/** The amber badge beside a percentage read from too few runs. */
export function LowSample() {
  return (
    <Badge variant="warning" line>
      {copy.lowSample}
    </Badge>
  );
}

/**
 * A share in a table cell: the percentage, a Low sample badge when it has
 * too few runs, and the exact counts under it. A dash when nothing was
 * counted, never a zero.
 */
export function ShareCell({
  share,
  align = 'end',
}: {
  share: Share | null;
  /** Lines the value up with a left- or right-aligned column. */
  align?: 'start' | 'end';
}) {
  if (share === null)
    return <span className="text-muted-foreground">{copy.none}</span>;
  return (
    <span
      className={cn(
        'inline-flex flex-col gap-0.5',
        align === 'end' ? 'items-end' : 'items-start',
      )}
    >
      <span className="inline-flex items-center gap-1.5">
        <span
          className={cn(
            'font-numeric font-semibold tabular-nums',
            !share.enoughRuns && 'text-muted-foreground',
          )}
        >
          {copy.pct(share.rate)}
        </span>
        {share.enoughRuns ? null : <LowSample />}
      </span>
      <span className="text-xs text-muted-foreground tabular-nums">
        {copy.runsOf(share.showed, share.runs)}
      </span>
    </span>
  );
}
