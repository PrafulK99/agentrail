import type { Inngest } from 'inngest';

import {
  SDK_SETUP_ATTEMPT_REPORTED,
  SDK_SETUP_DISCOVER,
  SDK_SETUP_WORK_AVAILABLE,
  type SdkSetupAttemptEvents,
  type SdkSetupDiscoveryRequests,
  sdkSetupPublishEventId,
} from '../../modules/sdk-setup/index.js';
import {
  reportException,
  type Telemetry,
} from '../../observability/reporter.js';

/**
 * Asks for one repository's discovery after the tick or Scan again that
 * made it `pending` commits. A send that fails throws to the Admin, and
 * ticking the repository again sends it again.
 */
export function createSdkSetupDiscoveryPublisher(
  inngest: Pick<Inngest, 'send'>,
): SdkSetupDiscoveryRequests {
  return {
    async request(data) {
      await inngest.send({ name: SDK_SETUP_DISCOVER, data });
    },
  };
}

/**
 * The attempt lifecycle's two events. A work hint that fails to send is
 * logged and reported, never thrown: the start or report it follows has
 * committed, and the lease sweep's wake finds the same work. A hand-off
 * that fails to send throws, so the runner's report is answered with an
 * error and repeated, and its repeat sends it again under the same id.
 */
export function createSdkSetupAttemptPublisher(
  inngest: Pick<Inngest, 'send' | 'logger'>,
  telemetry: Telemetry,
): SdkSetupAttemptEvents {
  return {
    async workAvailable() {
      try {
        await inngest.send({ name: SDK_SETUP_WORK_AVAILABLE, data: {} });
      } catch (err) {
        inngest.logger.error({ err }, 'Could not wake the SDK setup pool');
        reportException(telemetry, err);
      }
    },
    async attemptReported(data) {
      await inngest.send({
        id: sdkSetupPublishEventId(data.attemptId),
        name: SDK_SETUP_ATTEMPT_REPORTED,
        data,
      });
    },
  };
}
