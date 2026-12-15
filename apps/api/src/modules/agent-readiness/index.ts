import { createBlobStore } from '@agentrail/blob-storage/construction';
import type { BlobStoreFactory } from '../../ports/blob-store-factory.js';
import type { DatabaseRuntime } from '@agentrail/db';
import type { FastifyPluginAsync } from 'fastify';

import type { ReadinessConfig } from '../../plugins/config.js';
import { evidenceStoreConfiguration } from './evidence-store.js';
import { createReadinessExecutionService } from './execution-service.js';
import { readinessInternalRoutes } from './internal-routes.js';
import {
  createReadinessReadService,
  type ReadinessReadService,
} from './read-service.js';
import { readinessRoutes } from './routes.js';
import {
  createReadinessScanService,
  type ReadinessScanService,
} from './scan-service.js';
import type {
  CapturePath,
  CaptureReportedPublisher,
} from '../brand-vaults/index.js';
import type { PublicScanEndedPublisher } from './public-scan-events.js';
import type { ScoringPublisher } from './scoring-events.js';
import {
  createReadinessSettingsService,
  type ReadinessSettingsService,
} from './settings-service.js';

import type { WakeReadiness } from './work-events.js';
export interface ReadinessModuleOptions {
  readonly readiness: ReadinessConfig;
  readonly blobStoreFactory?: BlobStoreFactory;
  readonly wakeReadiness?: WakeReadiness;
  /** Hands a finished scan to the scoring function. */
  readonly publisher: ScoringPublisher;
  /** Tells whoever waits on a public scan that it ended. */
  readonly endedPublisher: PublicScanEndedPublisher;
  /** Tells the research run waiting on a capture request that it was reported. */
  readonly capturePublisher: CaptureReportedPublisher;
  /** On `sandbox`, capture requests are never handed to a worker. */
  readonly capturePath: CapturePath;
  readonly now?: () => Date;
}

/** What a member or admin does with readiness: the public routes and the agent tools. */
export interface ReadinessServices {
  readonly settings: ReadinessSettingsService;
  readonly scans: ReadinessScanService;
  readonly read: ReadinessReadService;
}

/**
 * The readiness services over one database and set of stores. The routes
 * build theirs, and the agent tools build their own of the same kind
 * (`buildAgentToolServices`); the services hold no state, so both act alike.
 */
export async function createReadinessServices(deps: {
  readonly database: DatabaseRuntime['db'];
  readonly readiness: ReadinessConfig;
  readonly blobStoreFactory?: BlobStoreFactory;
  readonly wakeReadiness?: WakeReadiness;
  readonly now?: () => Date;
}): Promise<ReadinessServices> {
  const clock = deps.now ? { now: deps.now } : {};
  const store = await (deps.blobStoreFactory ?? createBlobStore)(
    evidenceStoreConfiguration(deps.readiness),
  );
  const wake = deps.wakeReadiness ? { wakeReadiness: deps.wakeReadiness } : {};
  return {
    settings: createReadinessSettingsService({
      database: deps.database,
      ...wake,
      ...clock,
    }),
    scans: createReadinessScanService({
      database: deps.database,
      ...wake,
      ...clock,
    }),
    read: createReadinessReadService({ database: deps.database, store }),
  };
}

/**
 * Registers agent readiness's routes: the public ones a member or admin uses,
 * and the ones a readiness worker calls. No handlers, no logic.
 */
export const readinessModule: FastifyPluginAsync<
  ReadinessModuleOptions & { readonly services: ReadinessServices }
> = async (app, { services, ...options }) => {
  const clock = options.now ? { now: options.now } : {};

  await app.register(readinessRoutes, services);
  await app.register(readinessInternalRoutes, {
    workerSecret: options.readiness.workerSecret,
    execution: createReadinessExecutionService({
      database: app.db,
      publisher: options.publisher,
      endedPublisher: options.endedPublisher,
      capturePublisher: options.capturePublisher,
      capturePath: options.capturePath,
      ...clock,
    }),
  });
};

export {
  createReadinessScoringService,
  ReadinessScoringFailedError,
  type ReadinessScoringService,
} from './scoring-service.js';
export {
  createReadinessSiteFactsService,
  type ReadableSiteEvidence,
  type ReadinessSiteFactsService,
} from './site-facts-service.js';
export {
  createReadinessCheckAnswersService,
  type CheckAnswerInputs,
  type ReadinessCheckAnswersService,
} from './check-answers-service.js';
export type { AskOutcome } from './clef-question.js';
export type { ScanRef } from './scan-lifecycle.js';
export {
  createReadinessSummaryService,
  type ReadinessSummaryService,
  type SummaryOutcome,
} from './summary-service.js';
export {
  createReadinessCompanyCategoryService,
  type CompanyDetails,
  type ReadinessCompanyCategoryService,
} from './company-category-service.js';
export {
  ASKED_LOOKUP_SOURCES,
  createReadinessLookupsService,
  type StoredLookupAnswer,
  type StoredLookupSource,
  type LookupSourceSettings,
  type ReadinessLookupsService,
} from './lookups-service.js';
export { evidencePrefix } from './scan-policy.js';
export {
  shownResultsOnThreads,
  type ShownResultReader,
} from './shown-result-reader.js';
export {
  createShownResultFill,
  type ShownResultFill,
} from './shown-result-fill.js';
export {
  createPublicScanService,
  type PublicScanService,
} from './public-scan-service.js';
export { evidenceStoreConfiguration, readResult } from './evidence-store.js';
export {
  shownResultOf,
  shownResultSchema,
  type ShownResult,
} from './shown-result.js';
export {
  fillShownResult,
  findScoredScansWithoutShownResult,
} from './public-scan-repository.js';
export { checkChanges } from './comparison-policy.js';
export { publicScanResult } from './scan-detail-policy.js';
export {
  createReadinessScheduleService,
  type ReadinessScheduleService,
} from './schedule-service.js';
export {
  SCAN_REPORTED,
  scanOf,
  scanReportedSchema,
  type ScanReported,
  type ScoringPublisher,
} from './scoring-events.js';
export {
  PUBLIC_SCAN_ENDED,
  publicScanEndedSchema,
  type PublicScanEnded,
  type PublicScanEndedPublisher,
} from './public-scan-events.js';
export {
  startOrJoinPublicScan,
  type AskedScan,
} from './public-scan-service.js';
export { readinessWorkAvailable, type WakeReadiness } from './work-events.js';
