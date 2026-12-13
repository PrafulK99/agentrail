import type { Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import {
  AGENT_TOOL_CALLS_RECLASSIFY,
  RECLASSIFY_PAGE_SIZE,
  agentToolCallsReclassifySchema,
  type AgentToolCallsReclassifyService,
} from '../../../modules/agent-tool-analytics/index.js';
import { EventContractError } from '../../event-contract-error.js';

/** Default pages processed per Inngest step (10 × 1,000 = 10k rows). */
const DEFAULT_PAGES_PER_STEP = 10;
/** Default rest between steps to bound Postgres write IOPS. */
const DEFAULT_THROTTLE_MS = 500;
/** Max steps per single Inngest run before chaining a continuation event. */
const DEFAULT_MAX_CHUNKS_PER_RUN = 100;

function stripInngestMetadata(raw: unknown): unknown {
  if (typeof raw !== 'object' || raw === null || !('_inngest' in raw)) {
    return raw;
  }
  return Object.fromEntries(
    Object.entries(raw).filter(([key]) => key !== '_inngest'),
  );
}

/**
 * Durably reclassifies historical `agent_tool_calls` rows whose
 * `classifier_version < CLASSIFIER_VERSION` in bounded steps, chaining a
 * continuation event if more stale rows remain after `maxChunksPerRun`.
 */
export function createAgentToolCallsReclassifyFunction(
  inngest: Inngest,
  reclassify: AgentToolCallsReclassifyService,
  options?: { readonly maxChunksPerRun?: number },
) {
  const maxChunksPerRun =
    options?.maxChunksPerRun ?? DEFAULT_MAX_CHUNKS_PER_RUN;
  return inngest.createFunction(
    {
      id: 'agent-tool-calls-reclassify',
      retries: 4,
      concurrency: 1,
      triggers: [{ event: AGENT_TOOL_CALLS_RECLASSIFY }],
    },
    async ({ event, step }) => {
      const parsed = agentToolCallsReclassifySchema.safeParse(
        stripInngestMetadata(event.data),
      );
      if (!parsed.success) {
        throw new EventContractError(
          `${AGENT_TOOL_CALLS_RECLASSIFY} payload did not match schema`,
          { cause: parsed.error },
        );
      }
      const data = parsed.data;
      const pageSize = data.pageSize ?? RECLASSIFY_PAGE_SIZE;
      const pagesPerStep = data.pagesPerStep ?? DEFAULT_PAGES_PER_STEP;
      const throttleMs = data.throttleMs ?? DEFAULT_THROTTLE_MS;

      let classed = 0;
      let deleted = 0;

      for (let chunk = 0; chunk < maxChunksPerRun; chunk += 1) {
        // Sequential: each chunk updates/deletes stale rows so the next chunk advances.
        // eslint-disable-next-line no-await-in-loop
        const outcome = await step.run(
          `reclassify-chunk-${String(chunk)}`,
          () =>
            withDatabaseErrorTranslation(() =>
              reclassify.reclassifyChunk({ pageSize, maxPages: pagesPerStep }),
            ),
        );
        classed += outcome.classed;
        deleted += outcome.deleted;
        if (!outcome.hasMore) {
          return { status: 'done' as const, classed, deleted };
        }
        if (throttleMs > 0) {
          // eslint-disable-next-line no-await-in-loop
          await step.sleep(`throttle-${String(chunk)}`, throttleMs);
        }
        if (chunk + 1 >= maxChunksPerRun) {
          // eslint-disable-next-line no-await-in-loop
          await step.sendEvent('continue-reclassify', {
            name: AGENT_TOOL_CALLS_RECLASSIFY,
            data,
          });
          return {
            status: 'continued' as const,
            classed,
            deleted,
          };
        }
      }

      return { status: 'done' as const, classed, deleted };
    },
  );
}
