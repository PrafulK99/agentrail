import type { RecordingSummaryRequest } from './recording-summary-events.js';
import type { WakeRunner } from './work-events.js';
import {
  BlobStoreConfigurationError,
  storageProfileId,
  type BlobStore,
} from '@agentrail/blob-storage';
import { type BlobStoreConfiguration } from '@agentrail/blob-storage/construction';
import { createBlobStore } from '@agentrail/blob-storage/construction';
import type { BlobStoreFactory } from '../../ports/blob-store-factory.js';
import type { SimulationPersonaPage } from '@agentrail/contracts';
import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import type { Logger } from 'pino';

import {
  clientMetadataUrlOf,
  createConnectorInspectionRunnerService,
} from '../connector-inspections/index.js';
import type { PersonaOutcome } from '../simulation-persona/index.js';

import {
  createSimulationAnalyticsReadService,
  type SimulationAnalyticsReadService,
} from '../simulation-analytics/index.js';
import { modelPriceOf } from '../../adapters/models-dev/model-prices.js';
import {
  reportException,
  type Telemetry,
} from '../../observability/reporter.js';
import {
  createSimulationCatalogueService,
  type SimulationCatalogueService,
} from './catalogue-service.js';
import {
  createSimulationExecutionService,
  type JudgingRequests,
} from './execution-service.js';
import type { PersonaCallBounds } from '../../ports/simulation-persona.js';
import type {
  GettingInRequestedPublisher,
  SnapshotReader,
} from '../brand-vaults/index.js';
import { createSimulationPreparationService } from './preparation-service.js';
import {
  createSimulationProbeService,
  type ProbeReporting,
} from './probe-service.js';
import {
  createSimulationRunListService,
  type SimulationRunListService,
} from './run-list-service.js';
import {
  createSimulationRunSummaryService,
  type SimulationRunSummaryService,
} from './run-summary-service.js';
import { simulationInternalRoutes } from './internal-routes.js';
import {
  createSimulationRunReadService,
  type SimulationRunReadService,
} from './run-read-service.js';
import { simulationRoutes } from './routes.js';
import { simulationSettingsRoutes } from './settings-routes.js';
import { simulationRunNowRoutes } from './run-now-routes.js';
import {
  createSimulationRunNowService,
  type SimulationRunNowService,
} from './run-now-service.js';
import {
  createSimulationSettingsService,
  type SimulationSettingsService,
} from './settings-service.js';
import { createSimulationProviderRefusalService } from './provider-refusal-service.js';
import { simulationUsageRoutes } from './usage-routes.js';
import { createSimulationUsageService } from './usage-service.js';
import type { SdkSetupGatewayCalls } from '../sdk-setup/index.js';

import type { ExecutionQuotaPort } from '../../ports/execution-quota.js';

export interface SimulationModuleOptions {
  readonly wakeRunner?: WakeRunner | undefined;
  readonly timeBudgetSeconds: number;
  readonly leaseSeconds: number;
  readonly maxAttempts: number;
  /**
   * Shared with the credential gateway, which verifies what the claim mints
   * and stamps the usage it reports with it.
   */
  readonly runTokenSecret: string;
  /** Shared with every runner host, which stamps each call it makes. */
  readonly runnerSecret: string;
  /** Decrypts a claimed run's test credential; encrypts one an Admin stores. */
  readonly testCredentialKey: Buffer;
  /** Where a container reaches the gateway. */
  readonly gatewayBaseUrl: string;
  /** Where the runner put the records this module reads back. */
  readonly recordRoot: string;
  readonly recordStorageProfile: string;
  /** Deployed: the bucket the runner put them in, instead of `recordRoot`. */
  readonly recordBucket?: string;
  readonly recordRegion?: string;
  /**
   * `API_PUBLIC_URL`: where a connector inspection's client metadata
   * document is served from. Absent, inspections register their client.
   */
  readonly publicUrl?: string;
  /**
   * The gateway's reports for an SDK setup attempt, whose run token names
   * the attempt where a run's names its execution. Absent, only executions are
   * known.
   */
  readonly setupAttempts?: SdkSetupGatewayCalls;
  readonly now?: () => Date;
}

/** The persona's answer to an inspection's sign-in page, and how long it may take. */
export interface InspectionPersona {
  readonly answerPage: (
    page: SimulationPersonaPage,
    signal: AbortSignal | undefined,
    bounds: PersonaCallBounds,
  ) => Promise<PersonaOutcome>;
  readonly deadlineMs: number;
}

/**
 * The services a person or an agent uses on a workspace's runs: reading them,
 * launching one from text, and the workspace's schedule settings. Built once
 * and shared
 * by the simulation routes and the agent tools, so the record store is opened
 * once.
 */
export interface SimulationServices {
  readonly analytics: SimulationAnalyticsReadService;
  readonly catalogue: SimulationCatalogueService;
  readonly list: SimulationRunListService;
  readonly summary: SimulationRunSummaryService;
  readonly read: SimulationRunReadService;
  readonly settings: SimulationSettingsService;
  readonly runNow: SimulationRunNowService;
}

/**
 * What the simulation module shares with the rest of the application, built
 * once in its composition: the record store judging reads too, and where an
 * ended run is sent to be judged.
 */
export interface SimulationRuntime {
  /** Absent when the record store could not be opened at start-up. */
  readonly store: BlobStore | undefined;
  readonly judging: JudgingRequests;
  readonly requestRecordingSummary: (
    scope: RecordingSummaryRequest,
  ) => Promise<unknown>;
  /** Asks getting in to renew a login whose saved sign-in a run found stale. */
  readonly gettingIn: GettingInRequestedPublisher;
  /**
   * Where a claimed run's vault snapshot is read from: the readiness evidence
   * store. Absent where readiness is not configured.
   */
  readonly snapshots: SnapshotReader | undefined;
  /** Logs and reports a failure without changing the outcome it followed. */
  readonly reportFailure: (error: Error) => void;
  /**
   * Where install probes' outputs go; absent where readiness
   * is not configured.
   */
  readonly probes: ProbeReporting | undefined;
  /**
   * How many runs each organization may still start: Core's has no cap, the
   * hosted product's its plans' (`ExecutionQuotaPort`).
   */
  readonly quota: ExecutionQuotaPort;
}

/**
 * The runner's own record store. A place this process cannot use -- a
 * relative path, a folder another user owns, a bucket named without its
 * region -- is logged as an error naming the settings and reported, since
 * no retry fixes a setting, and whatever reads a stored file says records
 * are unavailable. It does not stop the API, which serves far more than this.
 */
export async function openSimulationRecordStore(
  options: Pick<
    SimulationModuleOptions,
    'recordRoot' | 'recordStorageProfile' | 'recordBucket' | 'recordRegion'
  >,
  log: Pick<Logger, 'error'>,
  telemetry: Telemetry,
  openBlobStore: BlobStoreFactory = createBlobStore,
): Promise<BlobStore | undefined> {
  try {
    return await openBlobStore(recordStore(options));
  } catch (error) {
    if (!(error instanceof BlobStoreConfigurationError)) throw error;
    log.error(
      {
        err: error,
        keys:
          options.recordBucket === undefined
            ? ['SIMULATION_RECORD_ROOT']
            : ['SIMULATION_RECORD_BUCKET', 'SIMULATION_RECORD_REGION'],
      },
      'Simulation records unavailable',
    );
    reportException(telemetry, error);
    return undefined;
  }
}

export function createSimulationServices(
  app: FastifyInstance,
  options: SimulationModuleOptions,
  runtime: SimulationRuntime,
): SimulationServices {
  const clock = options.now ? { now: options.now } : {};
  const store = runtime.store;
  return {
    analytics: createSimulationAnalyticsReadService({
      database: app.db,
    }),
    catalogue: createSimulationCatalogueService({
      database: app.db,
      timeBudgetSeconds: options.timeBudgetSeconds,
      wakeRunner: options.wakeRunner,
    }),
    list: createSimulationRunListService({ database: app.db }),
    summary: createSimulationRunSummaryService({ database: app.db }),
    read: createSimulationRunReadService({
      database: app.db,
      store,
      storageProfile: options.recordStorageProfile,
      snapshots: runtime.snapshots,
    }),
    settings: createSimulationSettingsService({ database: app.db, ...clock }),
    runNow: createSimulationRunNowService({
      database: app.db,
      snapshots: runtime.snapshots,
      timeBudgetSeconds: options.timeBudgetSeconds,
      quota: runtime.quota,
      wakeRunner: options.wakeRunner,
      ...clock,
    }),
  };
}

/** An inspection's persona route's deadline where no persona is configured to answer. */
const INSPECTION_PERSONA_DEADLINE_MS = 60_000;

/**
 * Registers the feature's routes over its shared services and builds the
 * runner's from configuration. No handlers, no logic.
 */
export const simulationModule: FastifyPluginAsync<
  SimulationModuleOptions & {
    services: SimulationServices;
    runtime: SimulationRuntime;
    /** Absent where the persona is not configured. */
    inspectionPersona?: InspectionPersona;
  }
> = async (app, options) => {
  const clock = options.now ? { now: options.now } : {};

  await app.register(simulationRoutes, options.services);
  await app.register(simulationSettingsRoutes, options.services);
  await app.register(simulationRunNowRoutes, options.services);

  await app.register(simulationInternalRoutes, {
    runnerSecret: options.runnerSecret,
    execution: createSimulationExecutionService({
      wakeRunner: options.wakeRunner,
      database: app.db,
      leaseSeconds: options.leaseSeconds,
      maxAttempts: options.maxAttempts,
      runTokenSecret: options.runTokenSecret,
      gatewayBaseUrl: options.gatewayBaseUrl,
      judging: options.runtime.judging,
      requestRecordingSummary: options.runtime.requestRecordingSummary,
      gettingIn: options.runtime.gettingIn,
      snapshots: options.runtime.snapshots,
      testCredentialKey: options.testCredentialKey,
      reportFailure: options.runtime.reportFailure,
      ...clock,
    }),
    preparation: createSimulationPreparationService({
      database: app.db,
      leaseSeconds: options.leaseSeconds,
      ...clock,
    }),
    probe: createSimulationProbeService({
      database: app.db,
      reporting: options.runtime.probes,
      leaseSeconds: options.leaseSeconds,
      ...clock,
    }),
    inspection: createConnectorInspectionRunnerService({
      database: app.db,
      leaseSeconds: options.leaseSeconds,
      tokenKey: options.testCredentialKey,
      clientMetadataUrl: clientMetadataUrlOf(options.publicUrl),
      answerPage: options.inspectionPersona?.answerPage,
      reportFailure: options.runtime.reportFailure,
      ...clock,
    }),
    personaDeadlineMs:
      options.inspectionPersona?.deadlineMs ?? INSPECTION_PERSONA_DEADLINE_MS,
  });

  await app.register(simulationUsageRoutes, {
    runTokenSecret: options.runTokenSecret,
    usage: createSimulationUsageService({
      database: app.db,
      priceOf: modelPriceOf,
      ...(options.setupAttempts
        ? { setupAttempts: options.setupAttempts }
        : {}),
      ...clock,
    }),
    refusals: createSimulationProviderRefusalService({
      wakeRunner: options.wakeRunner,
      database: app.db,
      maxAttempts: options.maxAttempts,
      ...(options.setupAttempts
        ? { setupAttempts: options.setupAttempts }
        : {}),
      ...clock,
    }),
  });
};

/**
 * Where the runner's records are read from: the deployed bucket when one is
 * configured, the runner's local root otherwise.
 */
function recordStore(
  options: Pick<
    SimulationModuleOptions,
    'recordRoot' | 'recordStorageProfile' | 'recordBucket' | 'recordRegion'
  >,
): BlobStoreConfiguration {
  const profileId = storageProfileId(options.recordStorageProfile);

  if (options.recordBucket === undefined) {
    // No object is written through it here, but constructing it creates its
    // root and `objects/` when they are missing.
    return {
      backend: 'filesystem',
      profileId,
      rootDirectory: options.recordRoot,
    };
  }
  if (options.recordRegion === undefined) {
    throw new BlobStoreConfigurationError(
      'region',
      'SIMULATION_RECORD_BUCKET is set, so SIMULATION_RECORD_REGION has to be too',
    );
  }
  // No credential here: the AWS SDK uses this task's own role.
  return {
    backend: 's3-compatible',
    profileId,
    bucket: options.recordBucket,
    region: options.recordRegion,
  };
}

export {
  createSimulationExecutionService,
  type JudgingRequests,
  type SimulationExecutionService,
} from './execution-service.js';
export {
  createSimulationProbeService,
  type ProbeReportedPublisher,
  type ProbeReporting,
  type SimulationProbeService,
  UnclaimedProbeError,
} from './probe-service.js';
export {
  createSimulationPreparationService,
  type SimulationPreparationService,
} from './preparation-service.js';
export { decideRunDisposition, type RunDisposition } from './run-policy.js';
export {
  createSimulationSchedulePauseService,
  type SimulationSchedulePauseService,
} from './schedule-pause-service.js';
export { refusalMessage as runNowRefusalMessage } from './run-now-refusal.js';

export { executionQuotaRoutes } from './execution-quota-routes.js';
