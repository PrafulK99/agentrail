import type { SimulationRunHeader } from '@agentrail/contracts';

/**
 * Whether the attempt shown is read as it goes: the run's own attempt while
 * it runs, or a run no runner has claimed yet. A run sent back to the queue
 * for a retry still names the attempt that ended, which has its record.
 */
export function isLiveAttempt(
  execution: Pick<SimulationRunHeader['execution'], 'state' | 'attempt'>,
  shown: number | undefined,
) {
  const current = execution.attempt ?? undefined;
  if (shown !== current) return false;
  return (
    execution.state === 'running' ||
    (execution.state === 'queued' && current === undefined)
  );
}
