import type { Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import {
  RAW_RETENTION_WORKSPACE_REQUESTED,
  RETENTION_STEPS,
  rawRetentionWorkspaceRequestedSchema,
  type RawRetentionService,
  type RetentionOutcome,
} from '../../../modules/raw-retention/index.js';
import { EventContractError } from '../../event-contract-error.js';

/**
 * Chunks one table may take in one pass. A chunk is up to 20 statements, so
 * this is millions of rows; a backlog beyond it waits for the next day's pass.
 */
const CHUNKS_PER_TABLE = 50;
/** Workspaces passed through at once across the environment. */
const WORKSPACES_AT_ONCE = 2;

/**
 * One workspace's retention pass: each table in order, in chunks, each chunk
 * its own step. With `dryRun` it only counts and logs what each table would
 * lose.
 */
export function createRawRetentionWorkspaceFunction(
  inngest: Inngest,
  retention: RawRetentionService,
  dryRun: boolean,
  now: () => Date = () => new Date(),
) {
  return inngest.createFunction(
    {
      id: 'raw-retention-workspace',
      retries: 4,
      concurrency: [
        { limit: 1, key: 'event.data.workspaceId' },
        { limit: WORKSPACES_AT_ONCE },
      ],
      triggers: [{ event: RAW_RETENTION_WORKSPACE_REQUESTED }],
    },
    async ({ event, step }) => {
      const parsed = rawRetentionWorkspaceRequestedSchema.safeParse(event.data);
      if (!parsed.success)
        throw new EventContractError('Retention requires a workspace.', {
          cause: parsed.error,
        });
      const { orgId, workspaceId } = parsed.data;
      const scope = { orgId, workspaceId };
      // One instant for the whole pass, kept across the job's replays: every
      // step ages rows from it, so a dry run counts what the real pass would
      // delete.
      const at = new Date(await step.run('instant', () => now().toISOString()));
      const totals: Record<string, number> = {};
      for (const table of RETENTION_STEPS) {
        totals[table] = 0;
        for (let chunk = 0; chunk < CHUNKS_PER_TABLE; chunk += 1) {
          // Sequential: a chunk ends before the next starts.
          // eslint-disable-next-line no-await-in-loop
          const outcome: RetentionOutcome = await step.run(
            `${table}-${String(chunk)}`,
            async () => {
              const result = await withDatabaseErrorTranslation(() =>
                retention.retain(scope, table, { dryRun, at }),
              );
              inngest.logger.info(
                { table, dryRun, ...result },
                dryRun
                  ? 'Retention counted what it would delete'
                  : 'Retention deleted rows',
              );
              return result;
            },
          );
          if (outcome.kind === 'skipped') break;
          totals[table] += outcome.rows;
          if (!outcome.more) break;
        }
      }
      return { dryRun, ...totals };
    },
  );
}
