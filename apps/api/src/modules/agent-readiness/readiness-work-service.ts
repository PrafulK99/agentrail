import type { DatabaseRuntime } from '@agentrail/db';

import {
  countCaptureRequestWork,
  type CapturePath,
} from '../brand-vaults/index.js';
import { countPublicScanWork } from './public-scan-repository.js';
import { countWorkspaceScanWork } from './scan-repository.js';

export interface ReadinessWork {
  readonly waiting: number;
  readonly running: number;
  readonly oldestAgeSeconds: number;
}

export interface ReadinessWorkService {
  count(): Promise<ReadinessWork>;
}

export function createReadinessWorkService(deps: {
  readonly database: DatabaseRuntime['db'];
  readonly capturePath: CapturePath;
  readonly now?: () => Date;
}): ReadinessWorkService {
  const now = deps.now ?? (() => new Date());
  return {
    async count() {
      const work = await Promise.all([
        countWorkspaceScanWork(deps.database),
        countPublicScanWork(deps.database),
        countCaptureRequestWork(deps.database, deps.capturePath),
      ]);
      const at = now().getTime();
      return work.reduce<ReadinessWork>(
        (total, { waiting, running, oldest }) => ({
          waiting: total.waiting + waiting,
          running: total.running + running,
          oldestAgeSeconds: Math.max(
            total.oldestAgeSeconds,
            oldest === null ? 0 : (at - oldest.getTime()) / 1000,
          ),
        }),
        { waiting: 0, running: 0, oldestAgeSeconds: 0 },
      );
    },
  };
}

export { wakeBatchWorkers as wakeReadinessWorkers } from '../batch-work.js';
