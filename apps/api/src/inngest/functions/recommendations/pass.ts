import type { Inngest } from 'inngest';
import { z } from 'zod';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import { RESEARCH_ENDED } from '../../../modules/brand-vaults/index.js';
import type { RecommendationsService } from '../../../modules/recommendations/index.js';
import { RUN_JUDGED } from '../../../modules/simulation-judging/judging-events.js';
import { EventContractError } from '../../event-contract-error.js';

// Debounce delivers only the last event, of either kind: only the scope is read.
const passScopeSchema = z.object({
  orgId: z.uuid(),
  workspaceId: z.uuid(),
});

/**
 * Recommendations' pass: a
 * minute after a workspace's last judged run, or after research publishes a
 * new vault version (which can prove a place or a truth), or ten minutes after
 * the first if they never pause, one pass reads the last seven days and
 * upserts the workspace's rows. `concurrency` keyed by workspace: two passes
 * would upsert one key from different reads. A retry is safe: the pass's
 * write is one transaction. Capability questions are asked before it opens.
 */
export function createRecommendationsPassFunction(
  inngest: Inngest,
  recommendations: RecommendationsService,
) {
  return inngest.createFunction(
    {
      id: 'recommendations-pass',
      retries: 4,
      debounce: {
        key: 'event.data.workspaceId',
        period: '1m',
        timeout: '10m',
      },
      concurrency: [{ limit: 1, key: 'event.data.workspaceId' }],
      // A test run never feeds the pass: it reads scheduled runs only.
      triggers: [
        { event: RUN_JUDGED, if: 'event.data.testId == null' },
        { event: RESEARCH_ENDED },
      ],
    },
    async ({ event, step }) => {
      const parsed = passScopeSchema.safeParse(event.data);
      if (!parsed.success)
        throw new EventContractError(
          'The recommendations pass was asked for with an event that names no workspace',
          { cause: parsed.error },
        );
      const { orgId, workspaceId } = parsed.data;
      return step.run('pass', () =>
        withDatabaseErrorTranslation(() =>
          recommendations.runPass({ orgId, workspaceId }),
        ),
      );
    },
  );
}
