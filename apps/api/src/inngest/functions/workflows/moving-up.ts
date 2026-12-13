import type { Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import {
  RUN_JUDGED,
  runJudgedSchema,
} from '../../../modules/simulation-judging/judging-events.js';
import {
  GENERATION_REQUESTED,
  type GenerationRequested,
} from '../../../modules/workflows/generation-events.js';
import type { MovingUpService } from '../../../modules/workflows/moving-up-service.js';
import { EventContractError } from '../../event-contract-error.js';

/**
 * Moving up: on every judged run, one read decides
 * whether this is the first run judged done on its workflow's version in
 * use while that version is not proven; then generation is asked to write
 * the workflow from that run's record. The event id is the version's, so a
 * second done run judged at the same moment is dropped; one try per version.
 */
export function createWorkflowMovingUpFunction(
  inngest: Inngest,
  movingUp: MovingUpService,
) {
  return inngest.createFunction(
    {
      id: 'workflow-moving-up',
      retries: 4,
      triggers: [{ event: RUN_JUDGED }],
    },
    async ({ event, step }) => {
      const parsed = runJudgedSchema.safeParse(event.data);
      if (!parsed.success)
        throw new EventContractError(
          'A judged run was sent to moving up with an event that names no run',
          { cause: parsed.error },
        );
      const { orgId, workspaceId, runId, passId } = parsed.data;
      const decided = await step.run('read', () =>
        withDatabaseErrorTranslation(() =>
          movingUp.check({ orgId, workspaceId }, { runId, passId }),
        ),
      );
      if (decided.kind === 'not_due') return decided;
      const requested: GenerationRequested = {
        schemaVersion: 1,
        orgId,
        workspaceId,
        workflowId: decided.workflowId,
        fromRunId: runId,
      };
      await step.sendEvent('send-generation-requested', {
        id: `moving-up-${decided.versionId}`,
        name: GENERATION_REQUESTED,
        data: requested,
      });
      return decided;
    },
  );
}
