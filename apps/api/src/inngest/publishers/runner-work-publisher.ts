import type { Inngest } from 'inngest';

import {
  runnerWorkAvailable,
  type WakeRunner,
} from '../../modules/simulations/work-events.js';
import {
  reportException,
  type Telemetry,
} from '../../observability/reporter.js';

export function createRunnerWorkPublisher(
  inngest: Inngest,
  telemetry: Telemetry,
): WakeRunner {
  return async () => {
    try {
      await inngest.send(runnerWorkAvailable);
      // eslint-disable-next-line argus/no-unexamined-catch -- best-effort: committed rows are found and woken by the lease sweep
    } catch (err) {
      // The request already committed. The lease sweep checks those same
      // rows and sends again, so a caller keeps the actual committed result.
      inngest.logger.error({ err }, 'Could not wake simulation runners');
      reportException(telemetry, err);
    }
  };
}
