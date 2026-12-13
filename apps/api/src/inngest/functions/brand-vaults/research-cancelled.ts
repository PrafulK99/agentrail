import type { Inngest } from 'inngest';
import { z } from 'zod';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import {
  RESEARCH_FAILED_CAUSE,
  type ResearchService,
} from '../../../modules/brand-vaults/research/research-service.js';
import {
  RESEARCH_ENDED,
  type ResearchEnded,
} from '../../../modules/brand-vaults/version-events.js';
import { EventContractError } from '../../event-contract-error.js';
import {
  parseTrigger,
  researchRunRowId,
  type createBrandVaultResearchFunction,
} from './research.js';

/** Inngest sends this when a run is cancelled; `onFailure` does not run then. */
export const FUNCTION_CANCELLED = 'inngest/function.cancelled';

/**
 * The cancelled-run event's data this function reads. The SDK's type names
 * only `function_id` and `run_id`; Inngest's reference also lists `event`,
 * "The cancelled function's original event payload"
 * (https://www.inngest.com/docs/reference/system-events/inngest-function-cancelled,
 * read 2026-11-03).
 */
const functionCancelledSchema = z.object({
  run_id: z.string().min(1),
  event: z.object({ name: z.string(), data: z.unknown() }),
});

/**
 * A cancelled research run ends its row and its capture requests as a failed
 * run does, then tells any run of the workspace waiting on it. Without
 * it the row stays `running` and every later run of the workspace waits on
 * it. The filter names the research function the way Inngest does: the
 * app's id, a hyphen, the function's id.
 */
export function createBrandVaultResearchCancelledFunction(
  inngest: Inngest,
  input: {
    readonly research: ResearchService;
    readonly researchFunction: ReturnType<
      typeof createBrandVaultResearchFunction
    >;
  },
) {
  const { research, researchFunction } = input;
  return inngest.createFunction(
    {
      id: 'brand-vault-research-cancelled',
      triggers: [
        {
          event: FUNCTION_CANCELLED,
          if: `event.data.function_id == '${researchFunction.id(inngest.id)}'`,
        },
      ],
    },
    async ({ event, step }) => {
      const parsed = functionCancelledSchema.safeParse(event.data);
      if (!parsed.success)
        throw new EventContractError(
          'Brand Vault research cancellation contract failed',
          { cause: parsed.error },
        );
      const { scope, input: trigger } = parseTrigger(parsed.data.event);
      // A person's edit has no run row.
      if (trigger.trigger === 'person') return;
      const runId = researchRunRowId(parsed.data.run_id);
      await step.run('fail-run', () =>
        withDatabaseErrorTranslation(() =>
          research.failRun({ ...scope, runId }, RESEARCH_FAILED_CAUSE),
        ),
      );
      const ended: ResearchEnded = { schemaVersion: 1, ...scope, runId };
      await step.sendEvent('send-ended', { name: RESEARCH_ENDED, data: ended });
    },
  );
}
