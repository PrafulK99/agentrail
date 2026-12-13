import type { Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import {
  wakeReadinessWorkers,
  type ReadinessWorkService,
} from '../../../modules/agent-readiness/readiness-work-service.js';
import { READINESS_WORK_AVAILABLE } from '../../../modules/agent-readiness/work-events.js';
import type { ReadinessBatch } from '../../../ports/readiness-batch.js';

export function createReadinessWorkFunction(
  inngest: Inngest,
  service: ReadinessWorkService,
  batch: ReadinessBatch,
  capacity: number,
) {
  return inngest.createFunction(
    {
      id: 'agent-readiness-wake-workers',
      concurrency: 1,
      debounce: { period: '2s', timeout: '10s' },
      triggers: [{ event: READINESS_WORK_AVAILABLE }],
    },
    ({ step }) =>
      step.run('recount-and-submit-readiness-jobs', () =>
        withDatabaseErrorTranslation(() =>
          wakeReadinessWorkers(service, batch, capacity),
        ),
      ),
  );
}
