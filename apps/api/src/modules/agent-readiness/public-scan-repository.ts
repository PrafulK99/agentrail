import { databaseHooks } from '../../ports/database-hooks.js';
import { ConfigurationError } from '../../errors/index.js';
import type { AgentReadinessScanStep } from '@agentrail/contracts';
import type { AgentReadinessScanState, DatabaseExecutor } from '@agentrail/db';
import type { ShownResult } from './shown-result.js';
import type {
  PublicScanRef,
  ScanLifecycleRepository,
} from './scan-lifecycle.js';
export interface PublicScanSummary {
  id: string;
  state: AgentReadinessScanState;
  trigger: 'operator_rescan' | 'scheduled' | 'visitor';
  created_at: Date;
}

export interface PublicScans {
  reachPublicScanStep(
    executor: DatabaseExecutor,
    input: {
      readonly scanId: string;
      readonly state: AgentReadinessScanState;
      readonly step: AgentReadinessScanStep;
      readonly now: Date;
    },
  ): Promise<void>;
  recordShownResult(
    executor: DatabaseExecutor,
    input: {
      readonly scanId: string;
      readonly shown: ShownResult;
    },
  ): Promise<void>;
  findScoredScansWithoutShownResult(
    executor: DatabaseExecutor,
    input: {
      readonly after: string | null;
      readonly limit: number;
      readonly onlyCurrent?: boolean;
    },
  ): Promise<string[]>;
  fillShownResult(
    executor: DatabaseExecutor,
    input: {
      readonly scanId: string;
      readonly shown: ShownResult;
    },
  ): Promise<boolean>;
  queueDueCompanies(
    executor: DatabaseExecutor,
    input: {
      readonly intervalDays: number;
      readonly now: Date;
    },
  ): Promise<string[]>;
  lockListedCompany(
    executor: DatabaseExecutor,
    companyId: string,
  ): Promise<
    | {
        id: string;
      }
    | undefined
  >;
  insertAskedScan(
    executor: DatabaseExecutor,
    input: {
      readonly companyId: string;
      readonly trigger: 'operator_rescan' | 'visitor';
      readonly now: Date;
    },
  ): Promise<PublicScanSummary | undefined>;
  findActivePublicScan(
    executor: DatabaseExecutor,
    companyId: string,
  ): Promise<PublicScanSummary | undefined>;
  findScanCompany(
    executor: DatabaseExecutor,
    ref: PublicScanRef,
  ): Promise<{
    domain: string;
    name: string;
    category_id: string | null;
  }>;
  listCategoryChoices(executor: DatabaseExecutor): Promise<
    {
      id: string;
      description: string | null;
      name: string;
    }[]
  >;
  fillCompanyDetails(
    executor: DatabaseExecutor,
    ref: PublicScanRef,
    input: {
      readonly categoryId: string | null;
      readonly name: string | null;
      readonly now: Date;
    },
  ): Promise<void>;
  countPublicScanWork(executor: DatabaseExecutor): Promise<{
    waiting: number;
    running: number;
    oldest: Date | null;
  }>;
  readonly publicScanLifecycle: ScanLifecycleRepository<PublicScanRef>;
}
function required(executor: DatabaseExecutor): PublicScans {
  const repo = databaseHooks(executor)?.publicScans;
  if (!repo)
    throw new ConfigurationError('The public repository is not registered');
  return repo;
}
export const reachPublicScanStep: PublicScans['reachPublicScanStep'] = (
  executor,
  ...args
) => required(executor).reachPublicScanStep(executor, ...args);
export const recordShownResult: PublicScans['recordShownResult'] = (
  executor,
  ...args
) => required(executor).recordShownResult(executor, ...args);
export const findScoredScansWithoutShownResult: PublicScans['findScoredScansWithoutShownResult'] =
  (executor, ...args) =>
    databaseHooks(executor)?.publicScans.findScoredScansWithoutShownResult(
      executor,
      ...args,
    ) ?? Promise.resolve([]);
export const fillShownResult: PublicScans['fillShownResult'] = (
  executor,
  ...args
) => required(executor).fillShownResult(executor, ...args);
export const queueDueCompanies: PublicScans['queueDueCompanies'] = (
  executor,
  ...args
) =>
  databaseHooks(executor)?.publicScans.queueDueCompanies(executor, ...args) ??
  Promise.resolve([]);
export const lockListedCompany: PublicScans['lockListedCompany'] = (
  executor,
  ...args
) => required(executor).lockListedCompany(executor, ...args);
export const insertAskedScan: PublicScans['insertAskedScan'] = (
  executor,
  ...args
) => required(executor).insertAskedScan(executor, ...args);
export const findActivePublicScan: PublicScans['findActivePublicScan'] = (
  executor,
  ...args
) => required(executor).findActivePublicScan(executor, ...args);
export const findScanCompany: PublicScans['findScanCompany'] = (
  executor,
  ...args
) => required(executor).findScanCompany(executor, ...args);
export const listCategoryChoices: PublicScans['listCategoryChoices'] = (
  executor,
  ...args
) => required(executor).listCategoryChoices(executor, ...args);
export const fillCompanyDetails: PublicScans['fillCompanyDetails'] = (
  executor,
  ...args
) => required(executor).fillCompanyDetails(executor, ...args);
export const countPublicScanWork: PublicScans['countPublicScanWork'] = (
  executor,
  ...args
) =>
  databaseHooks(executor)?.publicScans.countPublicScanWork(executor, ...args) ??
  Promise.resolve({ waiting: 0, running: 0, oldest: null });
export const publicScanLifecycle: ScanLifecycleRepository<PublicScanRef> = {
  claimWaiting: (executor, ...args) =>
    databaseHooks(executor)?.publicScans.publicScanLifecycle.claimWaiting(
      executor,
      ...args,
    ) ?? Promise.resolve([]),
  surfacesFor: (executor, ...args) =>
    databaseHooks(executor)?.publicScans.publicScanLifecycle.surfacesFor(
      executor,
      ...args,
    ) ?? Promise.resolve(new Map()),
  insertSurfaces: (executor, ...args) =>
    required(executor).publicScanLifecycle.insertSurfaces(executor, ...args),
  markRunning: (executor, ...args) =>
    required(executor).publicScanLifecycle.markRunning(executor, ...args),
  claimedWith: (executor, ...args) =>
    databaseHooks(executor)?.publicScans.publicScanLifecycle.claimedWith(
      executor,
      ...args,
    ) ?? Promise.resolve([]),
  lockById: (executor, ...args) =>
    databaseHooks(executor)?.publicScans.publicScanLifecycle.lockById(
      executor,
      ...args,
    ) ?? Promise.resolve(undefined),
  recordReport: (executor, ...args) =>
    required(executor).publicScanLifecycle.recordReport(executor, ...args),
  insertEvidence: (executor, ...args) =>
    required(executor).publicScanLifecycle.insertEvidence(executor, ...args),
  endSilent: (executor, ...args) =>
    databaseHooks(executor)?.publicScans.publicScanLifecycle.endSilent(
      executor,
      ...args,
    ) ?? Promise.resolve([]),
  stillScoring: (executor, ...args) =>
    databaseHooks(executor)?.publicScans.publicScanLifecycle.stillScoring(
      executor,
      ...args,
    ) ?? Promise.resolve([]),
  isBeingScored: (executor, ...args) =>
    databaseHooks(executor)?.publicScans.publicScanLifecycle.isBeingScored(
      executor,
      ...args,
    ) ?? Promise.resolve(false),
  recordScore: (executor, ...args) =>
    required(executor).publicScanLifecycle.recordScore(executor, ...args),
  recordSignInRequired: (executor, ...args) =>
    required(executor).publicScanLifecycle.recordSignInRequired(
      executor,
      ...args,
    ),
  recordScoringFailure: (executor, ...args) =>
    required(executor).publicScanLifecycle.recordScoringFailure(
      executor,
      ...args,
    ),
};
