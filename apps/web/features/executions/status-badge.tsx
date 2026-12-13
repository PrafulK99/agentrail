import type {
  SimulationRunEnding,
  SimulationRunStatus,
} from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { executionCopy as copy } from './copy';

// An attempt's ending in the word its run's status uses, so the run's page
// and its row in the list say the same thing.
export const STATUS_OF_ENDING: Readonly<
  Record<SimulationRunEnding, SimulationRunStatus>
> = {
  finished: 'finished',
  agent_failed: 'failed',
  time_limit_reached: 'timed_out',
  could_not_start: 'couldnt_start',
  interrupted: 'interrupted',
  cancelled: 'cancelled',
};

// Still going reads plainly; an ending that is not a finish is marked.
export function StatusBadge({ status }: { status: SimulationRunStatus }) {
  const going = status === 'waiting' || status === 'running';
  return (
    <Badge
      variant={
        going || status === 'cancelled'
          ? 'neutral'
          : status === 'finished'
            ? 'success'
            : 'error'
      }
    >
      {copy.statuses[status]}
    </Badge>
  );
}
