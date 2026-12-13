import type { FastifyPluginAsync } from 'fastify';

import { sdkSetupInternalRoutes } from './internal-routes.js';
import type { SdkSetupLocalRuns } from './local-run-service.js';
import { sdkSetupRoutes } from './routes.js';
import type { SdkSetupRunner } from './runner-service.js';
import type { SdkSetupService } from './service.js';

export interface SdkSetupModuleOptions {
  readonly service: SdkSetupService;
  readonly localRuns: SdkSetupLocalRuns;
  /**
   * The setup pool's routes, where the gateway (`ApiConfig.simulations`) and
   * the setup pool's own `SDK_SETUP_RUNNER_SECRET` are configured; absent,
   * none is registered.
   */
  readonly runner?: {
    readonly runner: SdkSetupRunner;
    readonly runnerSecret: string;
  };
}

export const sdkSetupModule: FastifyPluginAsync<SdkSetupModuleOptions> = async (
  app,
  options,
) => {
  await app.register(sdkSetupRoutes, {
    service: options.service,
    localRuns: options.localRuns,
  });
  if (options.runner)
    await app.register(sdkSetupInternalRoutes, options.runner);
};

export {
  parseSdkSetupOrganizationIds,
  sdkSetupAvailable,
  type SdkSetupSwitch,
} from './availability.js';
export {
  createSdkSetupDiscovery,
  type DiscoveryProblem,
  type DiscoveryRead,
  type SdkSetupDiscovery,
} from './discovery-service.js';
export { buildPlanSnapshot, type SnapshotBuild } from './domain/snapshot.js';
export { SdkSetupUnavailableError } from './errors.js';
export {
  SDK_SETUP_ATTEMPT_REPORTED,
  SDK_SETUP_DISCOVER,
  SDK_SETUP_WORK_AVAILABLE,
  sdkSetupAttemptReportedDataSchema,
  type SdkSetupAttemptEvents,
  type SdkSetupAttemptReportedData,
  sdkSetupDiscoverDataSchema,
  type SdkSetupDiscoverData,
  type SdkSetupDiscoveryRequests,
  sdkSetupPublishEventId,
} from './events.js';
export { SDK_SETUP_CAPS, type SdkSetupCaps } from './attempt-settings.js';
export {
  buildInstructions,
  INSTRUCTION_PACK_HOSTS,
  INSTRUCTION_PACK_VERSION,
} from './domain/instructions.js';
export {
  createSdkSetupGatewayCalls,
  createSdkSetupSweep,
  createSdkSetupWorkService,
  SdkSetupLeaseExpiredError,
  SdkSetupPublishGaveUpError,
  type SweptAttempt,
  type SdkSetupGatewayCalls,
  type SdkSetupSweep,
  type SdkSetupSweepResult,
  type SdkSetupWorkService,
} from './lifecycle-service.js';
export {
  createSdkSetupLocalRuns,
  type LocalRepositoryRef,
  type SdkSetupLocalRuns,
} from './local-run-service.js';
export {
  type BuildPoint,
  createSdkSetupPublish,
  type PublishProblem,
  type SdkSetupPublish,
} from './publish-service.js';
export {
  createSdkSetupPullRequestTracking,
  type SdkSetupPullRequestTracking,
  type TrackingProblem,
} from './pull-request-tracking.js';
export { createSdkSetupRunner, type SdkSetupRunner } from './runner-service.js';
export {
  findJsonSecrets,
  findSetupSecrets,
  type SetupSecretKind,
} from './secret-scan.js';
export { planInputOf, planViewOf, readPlanRows } from './plan-view.js';
export {
  createSdkSetupService,
  type SdkSetupGithubAccess,
  type SdkSetupService,
  type SdkSetupStarts,
} from './service.js';
