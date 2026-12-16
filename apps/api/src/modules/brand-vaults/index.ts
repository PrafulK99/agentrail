import type { FastifyPluginAsync } from 'fastify';

import { brandVaultRoutes } from './routes.js';
import type { BrandVaultService } from './service.js';

interface BrandVaultModuleOptions {
  brandVaultService: BrandVaultService;
}

export const brandVaultModule: FastifyPluginAsync<
  BrandVaultModuleOptions
> = async (app, options) => {
  await app.register(brandVaultRoutes, options);
};

export {
  createBrandVaultService,
  readFactEvidence,
  readFactSourceUrls,
  readUnreadableSources,
  researchRunStatus,
  type BrandVaultService,
} from './service.js';
// The current version's id and the newest research run, read with the
// caller's executor, so a page that reads several modules' records does it
// in one transaction (Get started).
export { findCurrentVersionId, findNewestRun } from './repository.js';
// What other modules read: a version's snapshot and the
// current version's id, the unreadable sources (as sentences, and page by
// page with the known-good re-captures for Recommendations), and the capture request
// lifecycle the readiness claim and report drive.
export {
  createSnapshotReader,
  type SnapshotReader,
  writeBlobOnce,
} from './snapshot-reader.js';
export {
  CAPTURE_BUDGET_SECONDS,
  CAPTURE_PREFIX,
  captureKey,
  captureRequestsClaimedWith,
  claimWaitingCaptureRequests,
  countCaptureRequestWork,
  findCapturesOf,
  endCaptureRequestWithResults,
  insertCaptures,
  lockCaptureRequestById,
  type CapturePath,
} from './capture-repository.js';
export {
  createCaptureSandboxService,
  recordCaptureReport,
  type CaptureSandboxService,
} from './capture-service.js';
export { captureInternalRoutes } from './capture-internal-routes.js';
export {
  CAPTURE_REPORTED,
  CAPTURE_REQUESTED,
  PROBE_REPORTED,
  RESEARCH_ENDED,
  captureRequestedEvent,
  type CaptureRequestedEvent,
  type CaptureRequestedPublisher,
  type CaptureReportedPublisher,
  type ResearchRequestedPublisher,
} from './version-events.js';
// Brand discovery's attempts: the sandbox's internal routes, registered with
// the other modules' routes.
export {
  accessRoutes,
  attemptInternalRoutes,
  gettingInInternalRoutes,
  type AttemptService,
  type GettingInService,
} from './attempts/index.js';
// Brand discovery's asks another module sends after its own commit: a
// stored test credential asks for getting in again and for discovery.
export {
  gettingInRequestedEvent,
  type GettingInRequestedEvent,
  type GettingInRequestedPublisher,
} from './attempts/attempt-events.js';
export {
  siteLoginOf,
  siteOfKey,
  websiteSavedEvent,
} from './attempts/getting-in-task.js';
export {
  attemptsRequestedEvent,
  type AttemptsRequestedPublisher,
} from './attempts/discovery-events.js';
// The operators' list in the admin panel: each kind's budget for the overdue
// rule, and the record's closed file names.
export { isRecordName, type AttemptKinds } from './attempts/index.js';
// The claim's assignment build: a vault snapshot read storage refused for
// good is not attempted again.
export { isStorageRefusal } from './attempts/attempt-record-store.js';
// Workflows from attempts: generation reads an attempt and its record, and
// a gate checks a proven version on the attempt's record.
export { findAttempt } from './attempts/attempt-repository.js';
export { loadAttemptRecord } from './attempts/attempt-record.js';
