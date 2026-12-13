import { parseArgs } from 'node:util';

import { createInngestClient } from '../inngest/client.js';
import {
  RECORDING_SUMMARY_BACKFILL_REQUESTED,
  recordingSummaryBackfillSchema,
} from '../modules/simulations/recording-summary-events.js';
import { createLogger } from '../observability/logger.js';
import { loadConfig } from '../plugins/config.js';

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      org: { type: 'string' },
      workspace: { type: 'string' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log('support:recording-summary --org <uuid> --workspace <uuid>');
    return;
  }
  const data = recordingSummaryBackfillSchema.parse({
    orgId: values.org,
    workspaceId: values.workspace,
  });
  const config = loadConfig(process.env);
  const result = await createInngestClient(config, createLogger(config)).send({
    name: RECORDING_SUMMARY_BACKFILL_REQUESTED,
    data,
  });
  console.log(JSON.stringify({ eventIds: result.ids }));
}

main().catch((error: unknown) => {
  console.error('Could not queue the recording summary backfill', error);
  process.exitCode = 1;
});
