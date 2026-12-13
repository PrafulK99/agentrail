import type { Inngest } from 'inngest';
import { z } from 'zod';

import {
  RESEARCH_REQUESTED,
  type ResearchRequested,
} from '../../../modules/brand-vaults/version-events.js';
import { EventContractError } from '../../event-contract-error.js';

/**
 * Judging sends this when agents chose a product the version doesn't list. The judging design owns the event; this is the shape the Brand
 * Vault reads from it.
 */
export const UNLISTED_PRODUCT_CHOSEN =
  'simulation-judging/unlisted-product.chosen';

export const unlistedProductChosenSchema = z
  .object({
    schemaVersion: z.literal(1),
    orgId: z.uuid(),
    workspaceId: z.uuid(),
    runId: z.uuid(),
    versionId: z.uuid(),
    name: z.string().trim().min(1),
    // The sites the final answer's cited line names, so research credits
    // the run to the one same-named competitor it meant. Optional: judging
    // replays a write step an older deploy stored without it.
    citedHosts: z.array(z.string().min(1)).optional(),
  })
  .strict();

/**
 * Runs feed the vault (F4): one research run per name per workspace per
 * window. The research event it sends carries an id that Inngest treats as
 * an idempotency key "over a 24 hour period"
 * (https://www.inngest.com/docs/guides/handling-idempotency, read
 * 2026-11-03), so the day's later runs that chose the same name are dropped, and with them the sites they cited: only the first run's choice is
 * credited. The run that chose it travels as `simulationRunId`, the sites
 * its cited line names as `citedHosts`.
 */
export function createBrandVaultRunFeedbackFunction(inngest: Inngest) {
  return inngest.createFunction(
    {
      id: 'brand-vault-run-feedback',
      triggers: [{ event: UNLISTED_PRODUCT_CHOSEN }],
    },
    async ({ event, step }) => {
      const parsed = unlistedProductChosenSchema.safeParse(event.data);
      if (!parsed.success)
        throw new EventContractError(
          'Brand Vault run feedback contract failed',
          {
            cause: parsed.error,
          },
        );
      const data: ResearchRequested = {
        schemaVersion: 1,
        orgId: parsed.data.orgId,
        workspaceId: parsed.data.workspaceId,
        trigger: 'run_feedback',
        name: parsed.data.name,
        simulationRunId: parsed.data.runId,
        ...(parsed.data.citedHosts === undefined
          ? {}
          : { citedHosts: parsed.data.citedHosts }),
      };
      // The event id is the workspace and the lowercased name: Inngest runs
      // functions for one event per id "over a 24 hour period", so the day's
      // later choices of the same name start nothing. Inngest's expressions
      // offer no lowercase, so the key is built here, not in `idempotency`.
      await step.sendEvent('request-research', {
        id: `brand-vault-run-feedback-${data.workspaceId}-${parsed.data.name.toLowerCase()}`,
        name: RESEARCH_REQUESTED,
        data,
      });
    },
  );
}
