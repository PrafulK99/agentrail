import type { Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import { wakeBatchWorkers } from '../../../modules/batch-work.js';
import type { RunnerWorkService } from '../../../modules/simulations/runner-work-service.js';
import { RUNNER_WORK_AVAILABLE } from '../../../modules/simulations/work-events.js';
import type { WorkerBatch } from '../../../ports/worker-batch.js';

export function createSimulationRunnerWorkFunction(
  inngest: Inngest,
  service: RunnerWorkService,
  batch: WorkerBatch,
  capacity: number,
) {
  return inngest.createFunction(
    {
      id: 'simulation-wake-runners',
      concurrency: 1,
      debounce: { period: '2s', timeout: '10s' },
      triggers: [{ event: RUNNER_WORK_AVAILABLE }],
    },
    ({ step }) =>
      step.run('recount-and-submit-runner-jobs', () =>
        withDatabaseErrorTranslation(() =>
          wakeBatchWorkers(service, batch, capacity),
        ),
      ),
  );
}
