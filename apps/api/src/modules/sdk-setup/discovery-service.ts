import {
  SDK_SETUP_SERVICES_MAX,
  type SdkSetupDiscoveryFailure,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';
import pLimit from 'p-limit';

import { buildStatusChange } from '../../domain/lifecycle-fields.js';
import {
  type GithubSdkSetup,
  type GithubSetupReader,
  type GithubSetupRepositoryRef,
  GithubTreeTooLargeError,
  IntegrationReadRejectedError,
} from '../../ports/integration-vendor.js';
import type { SnapshotReader } from '../brand-vaults/index.js';
import { isProductionEnvironment } from '../pr-checks/index.js';
import { sdkSetupAvailable, type SdkSetupSwitch } from './availability.js';
import {
  discoverServices,
  manifestsToRead,
  type RepositoryDiscovery,
} from './domain/discovery.js';
import {
  assignHosts,
  type DeploymentHost,
  serviceHostOf,
  vaultHostsOf,
} from './domain/hosts.js';
import type { SdkSetupDiscoverData } from './events.js';
import {
  beginDiscovery,
  deleteServicesNotFound,
  failDiscovery,
  type DiscoveredServiceRow,
  findRepositoryForDiscovery,
  lockLivePlanRepositoryById,
  recordDiscovered,
  type Scope,
  upsertDiscoveredServices,
} from './repository.js';

/**
 * `sdk-setup-discover-repo`'s work:
 * begin, read GitHub and the Brand Vault with no transaction open, then
 * write what was found in one short transaction. Each step answers a value
 * Inngest can store, so a retry repeats only the step that failed.
 */

/**
 * A repository's manifests read in one discovery, at most: a tree naming
 * more is a monorepo larger than one walk reads, recorded as
 * `repository_too_large`, as the tree walk itself is past its ceiling.
 */
export const MANIFESTS_READ_MAX = 400;
/** Files read at once: GitHub's contents API answers each in turn. */
const FILES_READ_AT_ONCE = 4;

/** Where the repository is on GitHub, for the reads. */
export interface DiscoveryTarget {
  readonly installationId: string;
  readonly githubRepositoryId: number;
  /** The commit the services were last read at. */
  readonly discoveredCommit: string | null;
}

export type DiscoveryBegin =
  | { readonly kind: 'begun'; readonly target: DiscoveryTarget }
  /**
   * Nothing to do: setup is not available to the organization, the row left
   * the plan, a newer ask owns it or it ended (`superseded`), its plan's
   * connection ended (a new connection starts a new plan), or it is paused.
   */
  | {
      readonly kind: 'skipped';
      readonly reason:
        | 'unavailable'
        | 'gone'
        | 'superseded'
        | 'connection_ended'
        | 'connection_paused';
    };

export type DiscoveryRead =
  /** The default branch is at the commit already read: the services stand. */
  | {
      readonly kind: 'unchanged';
      readonly fullName: string;
      readonly defaultBranch: string;
    }
  | {
      readonly kind: 'found';
      readonly fullName: string;
      readonly defaultBranch: string;
      readonly commit: string;
      readonly services: readonly DiscoveredServiceRow[];
      readonly unsupportedManifests: readonly string[];
      /** Whether GitHub's production deployments were read for hosts. */
      readonly deploymentsRead: boolean;
    }
  | { readonly kind: 'failed'; readonly failure: SdkSetupDiscoveryFailure };

/** What a read reports beside its answer: never stored, never in a step's value. */
export interface DiscoveryProblem {
  /** `error`: a failure no retry fixes, reported; `warn`: the customer's own state. */
  readonly level: 'error' | 'warn';
  readonly error: Error;
}

/** GitHub refused discovery for good: the installation, its policy, or a read. */
export class SdkSetupDiscoveryRefusedError extends Error {
  override readonly name = 'SdkSetupDiscoveryRefusedError';
}

/** The repository is gone from the installation: the customer's state, logged. */
export class SdkSetupRepositoryGoneError extends Error {
  override readonly name = 'SdkSetupRepositoryGoneError';
}

/** The default branch has no commit to read services at. */
export class SdkSetupRepositoryEmptyError extends Error {
  override readonly name = 'SdkSetupRepositoryEmptyError';
}

/**
 * Each write a run makes after it begins names the run (`runId`, Inngest's
 * own run id): only the run that began a discovery may record it or end
 * it, so a run that failed, or waits out its retries, cannot overwrite the
 * row once a Scan again has started a newer run.
 */
export interface SdkSetupDiscovery {
  /** Starts a `pending` discovery `running`, owned by `runId`. */
  begin(data: SdkSetupDiscoverData, runId: string): Promise<DiscoveryBegin>;
  read(
    data: SdkSetupDiscoverData,
    target: DiscoveryTarget,
    report: (problem: DiscoveryProblem) => void,
  ): Promise<DiscoveryRead>;
  /** Writes what was read; false when another run owns the row now, or it moved on. */
  record(
    data: SdkSetupDiscoverData,
    read: DiscoveryRead,
    runId: string,
  ): Promise<boolean>;
  /**
   * Ends a run Inngest gave up on, with its services kept: `github_unavailable`
   * when GitHub's retriable failures ran out, `could_not_finish` for any other
   * cause. Only the failed run's own row: `running` under its run id, or
   * still `pending` under its ask when it failed before it began (so a
   * `begin` that ran out of retries ends too). A newer ask since owns the
   * row otherwise, and its own run discovers it.
   */
  giveUp(
    data: SdkSetupDiscoverData,
    failure: 'github_unavailable' | 'could_not_finish',
    runId: string,
  ): Promise<boolean>;
}

function scopeOf(data: SdkSetupDiscoverData): Scope {
  return { orgId: data.orgId, workspaceId: data.workspaceId };
}

/** Reads every file discovery reads, a few at a time; a file gone since the walk is left out. */
async function readManifests(
  api: GithubSetupReader,
  paths: readonly string[],
  commit: string,
): Promise<Map<string, string>> {
  const limit = pLimit(FILES_READ_AT_ONCE);
  const reads = await Promise.all(
    paths.map((path) =>
      limit(async () => ({
        path,
        read: await api.readFileAt({ path, ref: commit }),
      })),
    ),
  );
  return new Map(
    reads.flatMap(({ path, read }) =>
      read.kind === 'read' ? [[path, read.text] as const] : [],
    ),
  );
}

export function createSdkSetupDiscovery(input: {
  readonly database: DatabaseRuntime['db'];
  readonly github: GithubSdkSetup;
  /** The Brand Vault's snapshots, where readiness runs; absent, no vault hosts. */
  readonly snapshots: SnapshotReader | undefined;
  readonly setup: SdkSetupSwitch | undefined;
  readonly now?: () => Date;
}): SdkSetupDiscovery {
  const { database, github, snapshots, setup } = input;
  const now = input.now ?? (() => new Date());

  /** Hosts from production deployments, when the installation may read them; null when not read. */
  async function deploymentHosts(
    ref: GithubSetupRepositoryRef,
    capabilities: { readDeployments: boolean; listEnvironments: boolean },
    report: (problem: DiscoveryProblem) => void,
  ): Promise<DeploymentHost[] | null> {
    if (!capabilities.readDeployments) return null;
    const deployments = capabilities.listEnvironments
      ? await environmentDeployments(ref, report)
      : await listedDeployments(ref, report);
    if (deployments === null) return null;
    return deployments.flatMap((deployment) => {
      const host =
        deployment.environmentUrl === null
          ? null
          : serviceHostOf(deployment.environmentUrl);
      return host === null
        ? []
        : [{ environment: deployment.environment, host }];
    });
  }

  async function listedDeployments(
    ref: GithubSetupRepositoryRef,
    report: (problem: DiscoveryProblem) => void,
  ) {
    const opening = await github.openForDeployments(ref);
    if (opening.kind === 'refused') {
      report(hostLookupSkipped(opening.message));
      return null;
    }
    return opening.api.newestLiveDeployments(isProductionEnvironment);
  }

  async function environmentDeployments(
    ref: GithubSetupRepositoryRef,
    report: (problem: DiscoveryProblem) => void,
  ) {
    const opening = await github.openForEnvironments(ref);
    if (opening.kind === 'refused') {
      report(hostLookupSkipped(opening.message));
      return null;
    }
    const environments = (await opening.api.listEnvironments()).filter(
      isProductionEnvironment,
    );
    const limit = pLimit(FILES_READ_AT_ONCE);
    const found = await Promise.all(
      environments.map((environment) =>
        limit(() => opening.api.newestLiveDeployment(environment)),
      ),
    );
    return found.filter((deployment) => deployment !== null);
  }

  async function vaultHosts(scope: Scope) {
    if (snapshots === undefined) return null;
    const versionId = await snapshots.currentVersionId(scope);
    if (versionId === undefined) return null;
    return vaultHostsOf(await snapshots.readVaultSnapshot(scope, versionId));
  }

  function rowsOf(
    discovery: RepositoryDiscovery,
    hosts: ReturnType<typeof assignHosts>,
  ): DiscoveredServiceRow[] {
    return discovery.services.map((service) => {
      const assigned =
        service.kind === 'cli' ? undefined : hosts.get(service.appPath);
      return {
        appPath: service.appPath,
        kind: service.kind,
        runtime: service.runtime,
        framework: service.framework,
        manifestPath: service.manifestPath,
        existingSdk: service.existingSdk?.sdk ?? null,
        existingSdkRange: service.existingSdk?.range ?? null,
        serviceName: service.serviceName,
        hosts: assigned?.hosts ?? [],
        hostsFrom: assigned?.from ?? null,
      };
    });
  }

  async function readRepository(
    data: SdkSetupDiscoverData,
    target: DiscoveryTarget,
    report: (problem: DiscoveryProblem) => void,
  ): Promise<DiscoveryRead> {
    const access = await github.installationAccess(target.installationId);
    if (access.kind === 'gone') {
      report({
        level: 'error',
        error: new SdkSetupDiscoveryRefusedError(
          "Finding a repository's services failed: GitHub says Agentrail's app was removed from the account",
        ),
      });
      return { kind: 'failed', failure: 'github_refused' };
    }
    const ref: GithubSetupRepositoryRef = {
      installationId: target.installationId,
      repositoryId: target.githubRepositoryId,
    };
    // Contents read is all discovery asks for: a read-only installation,
    // or one partly approved, still discovers.
    const opening = await github.openForReading(ref);
    if (opening.kind === 'refused') {
      const gone = opening.reason === 'repository_gone';
      report({
        level: gone ? 'warn' : 'error',
        error: gone
          ? new SdkSetupRepositoryGoneError(
              `Finding a repository's services stopped: ${opening.message}`,
            )
          : new SdkSetupDiscoveryRefusedError(
              `Finding a repository's services failed (${opening.reason}): ${opening.message}`,
            ),
      });
      return {
        kind: 'failed',
        failure: gone ? 'repository_gone' : 'github_refused',
      };
    }
    const { repository, api } = opening;
    const fullName = `${repository.owner}/${repository.name}`;
    const head = await api.branchHead(repository.defaultBranch);
    if (head === null) {
      report({
        level: 'warn',
        error: new SdkSetupRepositoryEmptyError(
          "Finding a repository's services stopped: its default branch has no commit",
        ),
      });
      return { kind: 'failed', failure: 'repository_empty' };
    }
    if (head === target.discoveredCommit)
      return {
        kind: 'unchanged',
        fullName,
        defaultBranch: repository.defaultBranch,
      };
    const paths = await api.manifestPathsAt(head);
    const toRead = manifestsToRead(paths);
    if (toRead.length > MANIFESTS_READ_MAX) {
      report({
        level: 'error',
        error: new GithubTreeTooLargeError(
          `Finding a repository's services failed: its tree names ${String(toRead.length)} manifests, more than the ${String(MANIFESTS_READ_MAX)} one discovery reads`,
        ),
      });
      return { kind: 'failed', failure: 'repository_too_large' };
    }
    const files = await readManifests(api, toRead, head);
    const discovery = discoverServices({
      repositoryName: repository.name,
      paths,
      files,
    });
    // More services than one snapshot names is more than one setup covers.
    if (discovery.services.length > SDK_SETUP_SERVICES_MAX) {
      report({
        level: 'error',
        error: new SdkSetupDiscoveryRefusedError(
          `Finding a repository's services stopped: it holds ${String(discovery.services.length)} services, more than the ${String(SDK_SETUP_SERVICES_MAX)} one setup covers`,
        ),
      });
      return { kind: 'failed', failure: 'repository_too_large' };
    }
    const deployments = await deploymentHosts(ref, access.capabilities, report);
    const hosts = assignHosts({
      repositoryName: repository.name,
      services: discovery.services,
      deployments,
      vault: await vaultHosts(scopeOf(data)),
    });
    return {
      kind: 'found',
      fullName,
      defaultBranch: repository.defaultBranch,
      commit: head,
      services: rowsOf(discovery, hosts),
      unsupportedManifests: discovery.unsupportedManifests,
      deploymentsRead: deployments !== null,
    };
  }

  return {
    async begin(data, runId) {
      const scope = scopeOf(data);
      // Nothing new starts for an organization setup is not available to.
      if (!sdkSetupAvailable(setup, scope.orgId))
        return { kind: 'skipped', reason: 'unavailable' };
      const row = await findRepositoryForDiscovery(
        database,
        scope,
        data.planRepositoryId,
      );
      if (row === undefined) return { kind: 'skipped', reason: 'gone' };
      if (row.connection_status === 'disconnected')
        return { kind: 'skipped', reason: 'connection_ended' };
      // A paused connection reads nothing; Scan again once it resumes.
      if (row.connection_status === 'paused')
        return { kind: 'skipped', reason: 'connection_paused' };
      const begun = await beginDiscovery(database, scope, {
        planRepositoryId: row.id,
        requestId: data.requestId,
        runId,
        change: buildStatusChange({
          status: 'running',
          changedBy: null,
          now: now(),
        }),
      });
      if (!begun) return { kind: 'skipped', reason: 'superseded' };
      return {
        kind: 'begun',
        target: {
          installationId: row.installation_id,
          githubRepositoryId: Number(row.github_repository_id),
          discoveredCommit: row.discovered_commit,
        },
      };
    },

    async read(data, target, report) {
      try {
        return await readRepository(data, target, report);
      } catch (error: unknown) {
        // A monorepo too large for one walk, and a read GitHub refused for
        // good, are endings of their own; a 5xx, a timeout or a rate limit
        // throws on, for Inngest to retry and, past its retries, `giveUp`.
        if (error instanceof GithubTreeTooLargeError) {
          report({ level: 'error', error });
          return { kind: 'failed', failure: 'repository_too_large' };
        }
        if (error instanceof IntegrationReadRejectedError) {
          report({ level: 'error', error });
          return { kind: 'failed', failure: 'github_refused' };
        }
        throw error;
      }
    },

    record(data, read, runId) {
      const scope = scopeOf(data);
      const at = now();
      return database.transaction().execute(async (trx) => {
        const locked = await lockLivePlanRepositoryById(
          trx,
          scope,
          data.planRepositoryId,
        );
        // A Scan again or an untick since this run began owns the row now.
        if (locked?.status !== 'running' || locked.discovery_run_id !== runId)
          return false;
        if (read.kind === 'failed')
          return failDiscovery(trx, scope, {
            planRepositoryId: locked.id,
            requestId: data.requestId,
            runId,
            change: buildStatusChange({
              status: 'failed',
              changedBy: null,
              now: at,
            }),
            failure: read.failure,
          });
        if (read.kind === 'found') {
          await upsertDiscoveredServices(trx, scope, {
            planRepositoryId: locked.id,
            services: read.services,
            now: at,
          });
          await deleteServicesNotFound(trx, scope, {
            planRepositoryId: locked.id,
            found: read.services,
          });
        }
        return recordDiscovered(trx, scope, {
          planRepositoryId: locked.id,
          runId,
          fullName: read.fullName,
          defaultBranch: read.defaultBranch,
          read:
            read.kind === 'found'
              ? {
                  discoveredCommit: read.commit,
                  unsupportedManifests: read.unsupportedManifests,
                }
              : null,
          change: buildStatusChange({
            status: 'discovered',
            changedBy: null,
            now: at,
          }),
        });
      });
    },

    giveUp(data, failure, runId) {
      return failDiscovery(database, scopeOf(data), {
        planRepositoryId: data.planRepositoryId,
        requestId: data.requestId,
        runId,
        change: buildStatusChange({
          status: 'failed',
          changedBy: null,
          now: now(),
        }),
        failure,
      });
    },
  };
}

function hostLookupSkipped(message: string): DiscoveryProblem {
  return {
    level: 'warn',
    error: new SdkSetupDiscoveryRefusedError(
      `Reading a repository's production deployments was refused, so its hosts come from the Brand Vault only: ${message}`,
    ),
  };
}
