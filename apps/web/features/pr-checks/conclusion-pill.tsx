import type { PrCheckConclusion, PrCheckSummary } from '@agentrail/contracts';
import { StatusPill } from '@agentrail/ui/components/status-pill';
import { prChecksCopy as copy } from './copy';

const TONES = {
  success: 'success',
  failure: 'error',
  neutral: 'neutral',
  skipped: 'neutral',
} as const satisfies Record<PrCheckConclusion, string>;

// How a check ended, or, while it runs, where it is.
export function ConclusionPill({
  check,
}: {
  check: Pick<PrCheckSummary, 'state' | 'conclusion'>;
}) {
  if (check.conclusion !== null) {
    return (
      <StatusPill tone={TONES[check.conclusion]}>
        {copy.conclusions[check.conclusion]}
      </StatusPill>
    );
  }
  if (check.state === 'ended') return null;
  return <StatusPill tone="warning">{copy.states[check.state]}</StatusPill>;
}
