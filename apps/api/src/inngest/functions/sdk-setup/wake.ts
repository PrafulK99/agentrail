import type { Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import { wakeBatchWorkers } from '../../../modules/batch-work.js';
import {
  SDK_SETUP_WORK_AVAILABLE,
  type SdkSetupWorkService,
} from '../../../modules/sdk-setup/index.js';
import type { WorkerBatch } from '../../../ports/worker-batch.js';

/**
 * `sdk-setup-wake`: recounts
 * claimable setup work and submits Batch jobs to the setup queue for it,
 * through the same `wakeBatchWorkers` simulations use. One at a time and
 * debounced as `simulation-wake-runners` is. Where the runner stack has not
 * published the setup pool (`SDK_SETUP_BATCH_*` unset), it submits nothing
 * and says so, since there is nothing to submit to.
 */
export function createSdkSetupWakeFunction(
  inngest: Inngest,
  work: SdkSetupWorkService,
  pool: { readonly batch: WorkerBatch; readonly capacity: number } | undefined,
) {
  return inngest.createFunction(
    {
      id: 'sdk-setup-wake',
      concurrency: 1,
      debounce: { period: '2s', timeout: '10s' },
      triggers: [{ event: SDK_SETUP_WORK_AVAILABLE }],
    },
    ({ step }) =>
      step.run('recount-and-submit-setup-jobs', async () => {
        if (pool === undefined) {
          inngest.logger.info(
            'SDK setup has no setup pool here (SDK_SETUP_BATCH_* unset): no job submitted',
          );
          return { pool: 'absent' as const, submitted: 0 };
        }
        const woken = await withDatabaseErrorTranslation(() =>
          wakeBatchWorkers(work, pool.batch, pool.capacity),
        );
        return { pool: 'present' as const, ...woken };
      }),
  );
}
