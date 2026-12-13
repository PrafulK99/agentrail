import type { Inngest } from 'inngest';
import { z } from 'zod';

import { attemptsRequestedSchema } from '../../../modules/brand-vaults/attempts/discovery-events.js';
import type { ResearchService } from '../../../modules/brand-vaults/research/research-service.js';
import { EventContractError } from '../../event-contract-error.js';
import {
  endScopedRuns,
  type createBrandVaultDiscoveryFunction,
} from './discovery.js';
import { FUNCTION_CANCELLED } from './research-cancelled.js';

/** The cancelled-run event's data this function reads (see research-cancelled.ts). */
const functionCancelledSchema = z.object({
  run_id: z.string().min(1),
  event: z.object({ name: z.string(), data: z.unknown() }),
});

/**
 * A cancelled discovery run ends the scoped research rows it may have open,
 * as a failed run does, and tells any run of the workspace waiting on them; its attempts are cancelled by the attempt
 * function's own `cancelOn`. It also sends `attempts.settled`: a cancelled
 * run reached no ending of its own, and generation's workflows that wait on
 * attempts settle on it. A row that was never opened matches nothing.
 */
export function createBrandVaultDiscoveryCancelledFunction(
  inngest: Inngest,
  input: {
    readonly research: ResearchService;
    readonly discoveryFunction: ReturnType<
      typeof createBrandVaultDiscoveryFunction
    >;
  },
) {
  const { research, discoveryFunction } = input;
  return inngest.createFunction(
    {
      id: 'brand-vault-discovery-cancelled',
      triggers: [
        {
          event: FUNCTION_CANCELLED,
          if: `event.data.function_id == '${discoveryFunction.id(inngest.id)}'`,
        },
      ],
    },
    async ({ event, step }) => {
      const cancelled = functionCancelledSchema.safeParse(event.data);
      if (!cancelled.success)
        throw new EventContractError(
          'Brand discovery cancellation contract failed',
          { cause: cancelled.error },
        );
      const original = attemptsRequestedSchema.safeParse(
        cancelled.data.event.data,
      );
      if (!original.success)
        throw new EventContractError(
          'Brand discovery cancellation contract failed',
          { cause: original.error },
        );
      const scope = {
        orgId: original.data.orgId,
        workspaceId: original.data.workspaceId,
      };
      await endScopedRuns(step, research, scope, cancelled.data.run_id);
    },
  );
}
