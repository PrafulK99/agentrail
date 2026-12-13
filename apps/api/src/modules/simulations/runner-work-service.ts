import type { DatabaseRuntime } from '@agentrail/db';

import { countRunnerInspections } from '../connector-inspections/index.js';
import { countRunnerBuilds } from './preparation-repository.js';
import { countRunnerProbes } from './probe-repository.js';
import { countRunnerRuns } from './run-repository.js';

export interface RunnerWork {
  readonly waiting: number;
  readonly running: number;
  readonly oldestAgeSeconds: number;
}

export interface RunnerWorkService {
  count(): Promise<RunnerWork>;
}

export function createRunnerWorkService(deps: {
  readonly database: DatabaseRuntime['db'];
  readonly now?: () => Date;
}): RunnerWorkService {
  const now = deps.now ?? (() => new Date());
  return {
    async count() {
      const current = now();
      const [runs, ...other] = await Promise.all([
        countRunnerRuns(deps.database, current),
        countRunnerBuilds(deps.database),
        countRunnerProbes(deps.database),
        countRunnerInspections(deps.database),
      ]);
      const at = current.getTime();
      return [...other, runs].reduce<RunnerWork>(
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
