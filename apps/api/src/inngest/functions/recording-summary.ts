import type { Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../errors/database-error.js';
import type { SimulationRunReadService } from '../../modules/simulations/run-read-service.js';
import {
  RECORDING_SUMMARY_BACKFILL_REQUESTED,
  RECORDING_SUMMARY_REQUESTED,
  recordingSummaryBackfillSchema,
  recordingSummaryRequestSchema,
} from '../../modules/simulations/recording-summary-events.js';
import { EventContractError } from '../event-contract-error.js';

const PAGE_SIZE = 100;

export function createRecordingSummaryFunctions(
  inngest: Inngest,
  read: Pick<
    SimulationRunReadService,
    'summarizeRecording' | 'listPendingRecordingSummaries'
  >,
  pageSize = PAGE_SIZE,
) {
  return [
    inngest.createFunction(
      {
        id: 'simulation-recording-summary',
        concurrency: [
          { limit: 4 },
          { limit: 1, key: 'event.data.executionId' },
        ],
        triggers: [{ event: RECORDING_SUMMARY_REQUESTED }],
      },
      async ({ event, step }) => {
        const parsed = recordingSummaryRequestSchema.safeParse(event.data);
        if (!parsed.success)
          throw new EventContractError(
            'Recording summary request contract failed',
            { cause: parsed.error },
          );
        return step.run('write-summary', () =>
          withDatabaseErrorTranslation(() =>
            read.summarizeRecording(parsed.data),
          ),
        );
      },
    ),
    inngest.createFunction(
      {
        id: 'simulation-recording-summary-backfill',
        concurrency: [{ limit: 1, key: 'event.data.workspaceId' }],
        triggers: [{ event: RECORDING_SUMMARY_BACKFILL_REQUESTED }],
      },
      async ({ event, step }) => {
        const parsed = recordingSummaryBackfillSchema.safeParse(event.data);
        if (!parsed.success)
          throw new EventContractError(
            'Recording summary backfill contract failed',
            { cause: parsed.error },
          );
        const { orgId, workspaceId, after } = parsed.data;
        const rows = await step.run('find-attempts', () =>
          withDatabaseErrorTranslation(() =>
            read.listPendingRecordingSummaries({
              orgId,
              workspaceId,
              after,
              limit: pageSize,
            }),
          ),
        );
        if (rows.length === 0) return { queued: 0 };
        const events = rows.map(({ runId, executionId }) => ({
          id: `recording-summary-${event.id}-${executionId}`,
          name: RECORDING_SUMMARY_REQUESTED,
          data: { orgId, workspaceId, runId, executionId },
        }));
        await step.sendEvent('queue-attempts', events);
        const last = rows.at(-1);
        if (rows.length === pageSize && last !== undefined) {
          // One page per invocation keeps the workflow's step count bounded.
          await step.sendEvent('queue-next-page', {
            name: RECORDING_SUMMARY_BACKFILL_REQUESTED,
            data: {
              orgId,
              workspaceId,
              after: { runId: last.runId, attempt: last.attempt },
            },
          });
        }
        return { queued: rows.length };
      },
    ),
  ] as const;
}
