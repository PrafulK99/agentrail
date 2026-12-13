import type { Inngest } from 'inngest';
import { z } from 'zod';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import {
  ATTEMPT_CAUSES,
  type AttemptService,
} from '../../../modules/brand-vaults/attempts/index.js';
import { EventContractError } from '../../event-contract-error.js';
import {
  parseAttemptRequested,
  type createBrandVaultAttemptFunction,
} from './attempt.js';
import { FUNCTION_CANCELLED } from './research-cancelled.js';

/** The cancelled-run event's data this function reads (see `research-cancelled.ts`). */
const functionCancelledSchema = z.object({
  event: z.object({
    name: z.string(),
    data: z.record(z.string(), z.unknown()),
  }),
});

/**
 * A cancelled attempt function runs no more steps, so this ends its row as
 * ours and stops its sandbox, as `brand-vault-research-cancelled` does for
 * research. The service sends `attempt.reported`
 * when it ends the row, so a caller held on this attempt wakes. An attempt
 * that had already ended keeps its ending. The filter names the attempt
 * function the way Inngest does: the app's id, a hyphen, the function's id.
 */
export function createBrandVaultAttemptCancelledFunction(
  inngest: Inngest,
  input: {
    readonly attempts: AttemptService;
    readonly attemptFunction: ReturnType<
      typeof createBrandVaultAttemptFunction
    >;
  },
) {
  const { attempts, attemptFunction } = input;
  return inngest.createFunction(
    {
      id: 'brand-vault-attempt-cancelled',
      triggers: [
        {
          event: FUNCTION_CANCELLED,
          if: `event.data.function_id == '${attemptFunction.id(inngest.id)}'`,
        },
      ],
    },
    async ({ event, step }) => {
      const parsed = functionCancelledSchema.safeParse(event.data);
      if (!parsed.success)
        throw new EventContractError(
          'Brand attempt cancellation contract failed',
          { cause: parsed.error },
        );
      const { orgId, workspaceId, attemptId } = parseAttemptRequested(
        parsed.data.event.data,
      );
      await step.run('end-cancelled', () =>
        withDatabaseErrorTranslation(() =>
          attempts.end(
            { orgId, workspaceId },
            attemptId,
            ATTEMPT_CAUSES.cancelled,
          ),
        ),
      );
      await step.run('stop-sandbox', () => attempts.stop(attemptId));
    },
  );
}
