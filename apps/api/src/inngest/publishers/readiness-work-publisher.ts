import type { Inngest } from 'inngest';

import {
  readinessWorkAvailable,
  type WakeReadiness,
} from '../../modules/agent-readiness/work-events.js';
import {
  reportException,
  type Telemetry,
} from '../../observability/reporter.js';

export function createReadinessWorkPublisher(
  inngest: Inngest,
  telemetry: Telemetry,
): WakeReadiness {
  return async () => {
    try {
      await inngest.send(readinessWorkAvailable);
      // eslint-disable-next-line argus/no-unexamined-catch -- best-effort: committed rows are found and woken by the hourly sweep
    } catch (err) {
      // The request already committed. The hourly sweep checks those same
      // rows and sends again, so a caller keeps the actual committed result.
      inngest.logger.error({ err }, 'Could not wake readiness workers');
      reportException(telemetry, err);
    }
  };
}
