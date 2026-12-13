import type { OrganizationPlanTier } from '@agentrail/contracts';
import type {
  DatabaseExecutor,
  DatabaseRuntime,
  RawBuilder,
} from '@agentrail/db';
import type {
  KyselyPlugin,
  PluginTransformQueryArgs,
  PluginTransformResultArgs,
} from 'kysely';
import type { AuditAttribution } from '../audit/audit-writer.js';
import type { WorkspaceScope } from './raw-event-store.js';
import type { PipelineStorage } from './raw-pipeline.js';
import type { PublicScans } from '../modules/agent-readiness/public-scan-repository.js';
import type { PublicJourneys } from '../modules/agent-journeys/repository.js';

interface Deletion {
  orgId: string;
  attribution: AuditAttribution;
  changedBy: string | null;
  now: Date;
}

export interface DatabaseHooks {
  readonly publicScans: PublicScans;
  readonly publicJourneys: PublicJourneys;
  readonly storage: PipelineStorage;
  readonly relabelWorkspace: typeof import('../modules/journey-linking/relabel.js').relabelWorkspace;
  readonly relabelWorkspaceChunk: typeof import('../modules/journey-linking/relabel.js').relabelWorkspaceChunk;
  readonly settledReadCutoff: typeof import('../adapters/raw-store/settled-cutoff.js').settledReadCutoff;
  readonly automaticResearch: RawBuilder<boolean>;
  capabilities(tx: DatabaseExecutor, orgId: string): Promise<string[]>;
  findPlanTier(
    tx: DatabaseExecutor,
    orgId: string,
  ): Promise<OrganizationPlanTier>;
  beforeWorkspaceDeletion(
    tx: DatabaseExecutor,
    input: WorkspaceScope & Deletion,
  ): Promise<void>;
  beforeOrganizationDeletion(
    tx: DatabaseExecutor,
    input: Deletion,
  ): Promise<void>;
  additionalEventReferences(
    input: WorkspaceScope & { eventIds: readonly string[] },
  ): RawBuilder<unknown>;
  newWorkspaceStorage(
    settings: import('../modules/workspaces/storage-defaults.js').NewWorkspaceStorageSettings,
    at: Date,
  ): object;
  readonly recordRunsLaunched: typeof import('../modules/simulations/run-ledger.js').recordRunsLaunched;
  readonly reconcileRunLedger: typeof import('../modules/simulations/run-ledger.js').reconcileRunLedger;
  readonly hasSignupAdmission: typeof import('../modules/organizations/signup-admission.js').hasSignupAdmission;
  readonly readHiddenJourneyWindows: typeof import('../modules/journey-linking/hidden-windows-repository.js').readHiddenJourneyWindows;
  readonly readAlertPausedJourneyWindows: typeof import('../modules/journey-linking/hidden-windows-repository.js').readAlertPausedJourneyWindows;
  readonly flushSettledJourneysAfterCommit: typeof import('../modules/journey-linking/settled-flush.js').flushSettledJourneysAfterCommit;
  readonly enqueueSubscriptionClose: typeof import('../modules/auth-sync-operations/subscription-close-repository.js').enqueueSubscriptionClose;
  readonly findExportCursor: typeof import('../modules/raw-retention/archive-cursor.js').findExportCursor;
  readonly recordLinkingInputDifference: typeof import('../modules/journey-linking/repository.js').recordLinkingInputDifference;
}

// Kysely carries the instance's plugins into each transaction. This plugin
// only identifies the owning application. Hooks always receive the caller's
// explicit executor, never a connection captured when the app was built.
class ApplicationHooks implements KyselyPlugin {
  constructor(readonly hooks: DatabaseHooks) {}
  transformQuery({ node }: PluginTransformQueryArgs) {
    return node;
  }
  transformResult({ result }: PluginTransformResultArgs) {
    return Promise.resolve(result);
  }
}
export function databaseHooks(
  executor: DatabaseExecutor,
): DatabaseHooks | undefined {
  return executor
    .getExecutor()
    .plugins.find(
      (plugin): plugin is ApplicationHooks =>
        plugin instanceof ApplicationHooks,
    )?.hooks;
}
export function withDatabaseHooks(
  runtime: DatabaseRuntime,
  hooks: DatabaseHooks | undefined,
): DatabaseRuntime {
  if (!hooks) return runtime;
  return { ...runtime, db: runtime.db.withPlugin(new ApplicationHooks(hooks)) };
}
