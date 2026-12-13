import type {
  RecommendationStatus,
  RecommendationSummary,
} from '@agentrail/contracts';
import { StatusPill } from '@agentrail/ui/components/status-pill';
import { recommendationsCopy as copy } from './copy';

const tones = {
  open: 'warning',
  fixed: 'success',
  muted: 'neutral',
} as const satisfies Record<RecommendationStatus, string>;

export function RecommendationStatusPill({
  status,
  className,
}: {
  status: RecommendationStatus;
  className?: string;
}) {
  return (
    <StatusPill tone={tones[status]} className={className}>
      {copy.statuses[status]}
    </StatusPill>
  );
}

// "Nov 14".
export const shortDay = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

/**
 * Whether the hits are runs that chose a competitor, so the counts read
 * "chose a competitor" rather than "hit it". A problem that works only on
 * some agents counts its failing agents' picks.
 */
export const pickedACompetitor = (
  item: Pick<RecommendationSummary, 'whatHappened' | 'failedAs'>,
) =>
  item.whatHappened === 'picked_a_competitor' ||
  item.failedAs === 'picked_a_competitor';
