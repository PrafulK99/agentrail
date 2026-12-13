import type { WakeRunner } from './work-events.js';
import type {
  BrandVaultSnapshot,
  SimulationKeyPlacement,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import {
  accessContextService,
  type AccessContextService,
} from '../../access/access-context-service.js';
import {
  auditWriter,
  type AuditAttribution,
  type BulkAuditWriter,
} from '../../audit/audit-writer.js';
import { InvariantViolationError } from '../../errors/index.js';
import type { SnapshotReader } from '../brand-vaults/index.js';
import type { ExecutionQuotaPort } from '../../ports/execution-quota.js';
import { lockOrganizationExecutionQuota } from './execution-quota-repository.js';
import { listHeldKeySurfaces } from './held-keys-repository.js';
import { keyPlacementOf, productLanguages } from './scenario-vault.js';
import { listPreparedStarters } from '../repositories/repository-lookup-repository.js';
import {
  PROMPT_SCHEDULE_QUEUE_CAP,
  allocateRuns,
  starterForLanguages,
} from './prompt-schedule-policy.js';
import {
  countQueuedRuns,
  findDuePairs,
  type DuePair,
} from './prompt-schedule-repository.js';
import { lockScenarioRunLaunches } from './run-repository.js';
import { recordRunsLaunched } from './run-ledger.js';
import { launchRun } from './run-launch.js';

/**
 * The schedule: every ready scenario runs <samples> times on
 * each of its agent models in each period of its workspace's cadence, trickled
 * out so the queue never holds more than its cap; runs waiting for a sign-up
 * inbox, outside the cap, are held to each pair's samples instead.
 *
 * **Launching is the duplicate prevention.** A pair is due while it has fewer
 * runs this period than its samples; writing a run counts toward them. A
 * retried tick launches only what is left, a tick that crashed halfway is
 * finished by the next, and two ticks never overlap (`concurrency: 1`). So
 * there are no idempotency keys.
 */

const SCHEDULE_ATTRIBUTION: AuditAttribution = {
  caller: { type: 'system', ref: 'simulation-prompt-schedule' },
  authorityUserId: null,
  authenticationMode: 'system',
};

/**
 * A workspace's due scenarios the schedule could not launch this tick: its
 * vault snapshot would not read, or holds no product a workflow names. They
 * are reported and left due; the other workspaces' runs launch.
 */
export class ScheduledLaunchError extends Error {
  override readonly name = 'ScheduledLaunchError';

  constructor(
    readonly workspaceId: string,
    reason: string,
    options?: ErrorOptions,
  ) {
    super(`Launching scheduled runs failed: ${reason}`, options);
  }
}

export interface SimulationPromptScheduleService {
  /** Tops the queue up with due pairs; the number of runs launched. */
  launchDue(): Promise<number>;
}

export interface SimulationPromptScheduleDependencies {
  readonly database: DatabaseRuntime['db'];
  readonly wakeRunner?: WakeRunner | undefined;
  readonly snapshots: SnapshotReader;
  readonly timeBudgetSeconds: number;
  /** How many runs each organization may still start (`ExecutionQuotaPort`). */
  readonly quota: ExecutionQuotaPort;
  readonly reportFailure: (error: Error) => void;
  readonly access?: Pick<AccessContextService, 'shareLiveWorkspace'>;
  readonly audit?: BulkAuditWriter;
  readonly now?: () => Date;
}

interface PlannedPair {
  readonly pair: DuePair;
  readonly runs: number;
}

/** What every run a workspace launches this tick takes from its vault. */
interface WorkspaceVault {
  readonly versionId: string;
  readonly snapshot: BrandVaultSnapshot;
  /** Its API surfaces holding a live test key (`listHeldKeySurfaces`). */
  readonly heldKeys: ReadonlySet<string>;
}

/** The planned pairs of each scenario together, in the order they were read. */
function byScenario(
  planned: readonly PlannedPair[],
): Array<[PlannedPair, ...PlannedPair[]]> {
  const groups = new Map<string, [PlannedPair, ...PlannedPair[]]>();
  for (const entry of planned) {
    const group = groups.get(entry.pair.scenario_id);
    if (group) group.push(entry);
    else groups.set(entry.pair.scenario_id, [entry]);
  }
  return [...groups.values()];
}

export function createSimulationPromptScheduleService(
  deps: SimulationPromptScheduleDependencies,
): SimulationPromptScheduleService {
  const access = deps.access ?? accessContextService;
  const audit = deps.audit ?? auditWriter;
  const now = deps.now ?? (() => new Date());

  /**
   * A workspace's current vault version and its snapshot, read before any
   * transaction: a scheduled run stamps the workspace's current version. Undefined, and
   * reported, when it cannot be had.
   */
  async function readVault(scope: {
    orgId: string;
    workspaceId: string;
  }): Promise<WorkspaceVault | undefined> {
    let versionId: string | undefined;
    let snapshot: BrandVaultSnapshot | undefined;
    try {
      versionId = await deps.snapshots.currentVersionId(scope);
      if (versionId !== undefined)
        snapshot = await deps.snapshots.readVaultSnapshot(scope, versionId);
    } catch (error: unknown) {
      // Whatever the store or the parse refused, it is this workspace's
      // runs' failure, reported, and never the other workspaces'.
      deps.reportFailure(
        new ScheduledLaunchError(
          scope.workspaceId,
          "the workspace's vault snapshot could not be read",
          { cause: error },
        ),
      );
      return undefined;
    }
    if (versionId !== undefined && snapshot !== undefined)
      return {
        versionId,
        snapshot,
        heldKeys: await listHeldKeySurfaces(deps.database, scope),
      };
    // A ready workflow version links to a vault version, and a scenario is
    // generated from one, so a workspace with a due scenario has one.
    deps.reportFailure(
      new ScheduledLaunchError(
        scope.workspaceId,
        'a workspace with a due scenario has no vault version',
      ),
    );
    return undefined;
  }

  /**
   * The due pairs this tick can launch, with each workspace's vault and each
   * scenario's key placement. A workspace whose vault cannot be read, or a
   * scenario whose product its current vault version lacks, is reported and
   * left out, and the read is repeated without it, so it never holds the room
   * of the scenarios behind it. Each repeat leaves out at least one more
   * workspace or scenario, so the rounds end.
   */
  async function readLaunchable(at: Date, room: number) {
    const vaults = new Map<string, WorkspaceVault>();
    const placements = new Map<string, SimulationKeyPlacement | null>();
    // A scenario with no workflow starts from the starter its product's
    // languages pick, among those that can start a run now.
    const prepared = await listPreparedStarters(deps.database);
    const remainingByOrg = new Map<string, number | null>();
    const skip = {
      orgIds: [] as string[],
      workspaceIds: [] as string[],
      scenarioIds: [] as string[],
    };
    for (;;) {
      // Each due pair takes at least one place, so `room` pairs are enough
      // to fill the room.
      // eslint-disable-next-line no-await-in-loop -- each round reads what the last one left out
      const due = await findDuePairs(deps.database, {
        now: at,
        limit: room,
        skip,
      });
      const unchecked = new Set(due.map(({ org_id }) => org_id));
      // eslint-disable-next-line no-await-in-loop -- each round checks the organizations that just became visible
      const quotas = await deps.quota.readMany(
        deps.database,
        [...unchecked].filter((orgId) => !remainingByOrg.has(orgId)),
        at,
      );
      const previouslySkippedOrgs = skip.orgIds.length;
      for (const [orgId, { remaining }] of quotas) {
        remainingByOrg.set(orgId, remaining);
        if (remaining === 0) skip.orgIds.push(orgId);
      }
      // An organization with no slots must give its rooms in the due read
      // back to the organizations behind it, before any vault is read.
      if (skip.orgIds.length > previouslySkippedOrgs) continue;

      const unread = new Map<string, { orgId: string; workspaceId: string }>();
      for (const pair of due) {
        if (!vaults.has(pair.workspace_id)) {
          unread.set(pair.workspace_id, {
            orgId: pair.org_id,
            workspaceId: pair.workspace_id,
          });
        }
      }
      // eslint-disable-next-line no-await-in-loop -- each round reads what the last one left out
      const read = await Promise.all(
        [...unread.values()].map(
          async (scope) => [scope.workspaceId, await readVault(scope)] as const,
        ),
      );
      let left = 0;
      for (const [workspaceId, vault] of read) {
        if (vault) vaults.set(workspaceId, vault);
        else {
          skip.workspaceIds.push(workspaceId);
          left += 1;
        }
      }
      for (const pair of due) {
        const vault = vaults.get(pair.workspace_id);
        if (!vault || placements.has(pair.scenario_id)) continue;
        // A scenario with no workflow is given no key, so its product need
        // not be in the vault; its starter follows its configured starter_mode
        // (`empty`, `selected`, or `auto` language matching).
        if (pair.workflow_version_id === null) {
          if (pair.starter_mode === 'selected') {
            const found = prepared.find(
              (s) => s.id === pair.starter_repository_id,
            );
            if (found === undefined) {
              skip.scenarioIds.push(pair.scenario_id);
              left += 1;
              continue;
            }
          } else if (pair.starter_mode === 'auto') {
            const starter = starterForLanguages(
              prepared,
              productLanguages(vault.snapshot, pair.product_key),
            );
            if (starter === undefined) {
              skip.scenarioIds.push(pair.scenario_id);
              left += 1;
              continue;
            }
          }
        }
        const placement =
          pair.workflow_version_id === null
            ? null
            : keyPlacementOf(vault.snapshot, pair.product_key, vault.heldKeys);
        if (placement === undefined) {
          deps.reportFailure(
            new ScheduledLaunchError(
              pair.workspace_id,
              "the workspace's current vault version holds no product a ready workflow names",
            ),
          );
          skip.scenarioIds.push(pair.scenario_id);
          left += 1;
        } else {
          placements.set(pair.scenario_id, placement);
        }
      }
      if (left === 0)
        return { due, vaults, placements, prepared, remainingByOrg };
    }
  }

  return {
    async launchDue() {
      const at = now();
      const room =
        PROMPT_SCHEDULE_QUEUE_CAP - (await countQueuedRuns(deps.database));
      if (room <= 0) return 0;

      const { due, vaults, placements, prepared, remainingByOrg } =
        await readLaunchable(at, room);
      const planned = allocateRuns(due, room, {
        organizationOf: (pair) => pair.org_id,
        remainingByOrg,
      });
      let launched = 0;
      try {
        for (const group of byScenario(planned)) {
          const [{ pair: first }] = group;
          const vault = vaults.get(first.workspace_id);
          const placement = placements.get(first.scenario_id);
          if (vault === undefined || placement === undefined) {
            throw new InvariantViolationError(
              'Launching scheduled runs failed: a launchable pair has no vault or key placement',
            );
          }

          // One short transaction per scenario. A launch refused here -- an
          // agent model retired or a starter unprepared since the read --
          // throws, and the tick is retried; a launched pair is no longer due.
          // eslint-disable-next-line no-await-in-loop
          launched += await deps.database.transaction().execute(async (tx) => {
            const workspace = await access.shareLiveWorkspace(tx, {
              orgId: first.org_id,
              workspaceId: first.workspace_id,
            });
            if (!workspace) return 0;
            await lockScenarioRunLaunches(tx, {
              orgId: workspace.org_id,
              workspaceId: workspace.id,
            });

            await lockOrganizationExecutionQuota(tx, workspace.org_id);
            const { remaining } = await deps.quota.read(
              tx,
              workspace.org_id,
              at,
            );
            if (remaining === 0) return 0;

            // Read again under the lock: a run may have been launched since,
            // and then less, or nothing, is left to launch.
            const stillDue = await findDuePairs(tx, {
              now: at,
              limit: group.length,
              scenario: {
                orgId: workspace.org_id,
                workspaceId: workspace.id,
                id: first.scenario_id,
                agentModelIds: group.map((entry) => entry.pair.agent_model_id),
              },
            });
            let written = 0;
            const launchedIds: string[] = [];
            for (const pair of stillDue) {
              const slots =
                remaining === null ? pair.missing : remaining - written;
              if (slots === 0) break;
              const plannedPair = group.find(
                (entry) => entry.pair.agent_model_id === pair.agent_model_id,
              );
              const runs = Math.min(
                plannedPair?.runs ?? 0,
                pair.missing,
                slots,
              );
              let start:
                | { readonly workflowVersionId: string }
                | { readonly starterRepositoryId?: string }
                | undefined;
              if (pair.workflow_version_id !== null) {
                start = { workflowVersionId: pair.workflow_version_id };
              } else if (pair.starter_mode === 'empty') {
                start = {};
              } else if (pair.starter_mode === 'selected') {
                const found = prepared.find(
                  (s) => s.id === pair.starter_repository_id,
                );
                start = found ? { starterRepositoryId: found.id } : undefined;
              } else {
                const starter = starterForLanguages(
                  prepared,
                  productLanguages(vault.snapshot, pair.product_key),
                );
                start = starter
                  ? { starterRepositoryId: starter.id }
                  : undefined;
              }
              if (start === undefined) continue;
              for (let left = runs; left > 0; left -= 1) {
                // One transaction executor: launches run one after another.
                // eslint-disable-next-line no-await-in-loop
                const { runId } = await launchRun(tx, audit, {
                  orgId: workspace.org_id,
                  workspaceId: workspace.id,
                  agentModelId: pair.agent_model_id,
                  runKind: 'scenario',
                  ...start,
                  scenarioVersionId: pair.scenario_version_id,
                  brandVaultVersionId: vault.versionId,
                  // Every scheduled run finds the product's MCP server itself
                  // in this version (the user, 2026-11-05).
                  mcpSetting: 'found',
                  // The pair as read under the lock: a workflow removed since
                  // the first read leaves a run with no workflow, and so no key.
                  keyPlacement:
                    pair.workflow_version_id === null ? null : placement,
                  timeBudgetSeconds: deps.timeBudgetSeconds,
                  attribution: SCHEDULE_ATTRIBUTION,
                  now: at,
                });
                launchedIds.push(runId);
                written += 1;
              }
            }
            await recordRunsLaunched(tx, {
              orgId: workspace.org_id,
              runIds: launchedIds,
            });
            return written;
          });
        }
      } finally {
        if (launched > 0) await deps.wakeRunner?.();
      }
      return launched;
    },
  };
}
