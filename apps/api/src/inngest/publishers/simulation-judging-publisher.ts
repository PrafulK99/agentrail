import type { Inngest } from 'inngest';

import {
  RUN_JUDGING_REQUESTED,
  type RunJudgingRequested,
} from '../../modules/simulation-judging/judging-events.js';
import type { JudgingRequests } from '../../modules/simulations/execution-service.js';

/**
 * A run's first judgment, asked for by `report()` and the lease sweep after
 * the ending commits. The id is the run's and the attempt's that ended it:
 * Inngest drops a second event with the same id for 24 hours, so an ending is
 * judged once however many senders fire, and a run the provider's refusal
 * sent back to the queue is judged again when its next attempt ends.
 */
export function createJudgingRequestPublisher(
  inngest: Pick<Inngest, 'send'>,
): JudgingRequests {
  return {
    async request({ executionId, ...run }) {
      const data: RunJudgingRequested = {
        schemaVersion: 1,
        ...run,
        trigger: 'run_ended',
      };
      await inngest.send({
        id: `judge-${run.runId}-${executionId}`,
        name: RUN_JUDGING_REQUESTED,
        data,
      });
    },
  };
}
