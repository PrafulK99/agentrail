import type { GetStartedState } from '@agentrail/contracts';
import type { ChecklistStatusValue } from '@agentrail/ui/components/checklist-status';

/** A step's state as the shared checklist status names it. */
export const STATUS: Record<GetStartedState, ChecklistStatusValue> = {
  done: 'Done',
  waiting: 'Waiting',
  attention: 'Needs attention',
  to_do: 'To do',
};
