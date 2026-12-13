import type { SdkSetupPlanSnapshot } from '@agentrail/contracts';
import type {
  DatabaseExecutor,
  IntegrationConnectionStatus,
  SdkSetupAttemptFailure,
  SdkSetupAttemptMode,
  SdkSetupAttemptStatus,
  SdkSetupPrState,
} from '@agentrail/db';

import {
  insertActiveOrganizationGraph,
  workspaceBuilder,
} from '../../support/auth-tenancy-builders.js';

/**
 * Rows for the attempt lifecycle's tests, inserted as a start, a claim or a
 * publish would leave them, so a test of the claim, the sweep or the wake
 * starts from the state it is about. Each row satisfies the table's checks.
 */

export type Graph = Awaited<ReturnType<typeof insertActiveOrganizationGraph>>;

export interface SeededWorkspace {
  readonly graph: Graph;
  readonly orgId: string;
  readonly workspaceId: string;
  readonly userId: string;
  readonly connectionId: string;
  readonly installationId: string;
  readonly planId: string;
}

let installations = 0;

/** A workspace with a GitHub connection and its plan. */
export async function seedWorkspace(
  db: DatabaseExecutor,
  options: {
    readonly connection?: IntegrationConnectionStatus;
    readonly graph?: Graph;
  } = {},
): Promise<SeededWorkspace> {
  const graph = options.graph ?? (await insertActiveOrganizationGraph(db));
  installations += 1;
  const installationId = `installation-${String(installations)}-${graph.workspace.id.slice(0, 8)}`;
  const status = options.connection ?? 'connected';
  const connection = await db
    .insertInto('integration_connections')
    .values({
      org_id: graph.organization.id,
      workspace_id: graph.workspace.id,
      provider: 'github',
      external_id: installationId,
      external_name: 'example-org',
      created_by: graph.user.id,
      status,
      ended_by_reason: status === 'disconnected' ? 'removed_at_vendor' : null,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const plan = await db
    .insertInto('sdk_setup_plans')
    .values({
      org_id: graph.organization.id,
      workspace_id: graph.workspace.id,
      connection_id: connection.id,
      created_by: graph.user.id,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return {
    graph,
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
    userId: graph.user.id,
    connectionId: connection.id,
    installationId,
    planId: plan.id,
  };
}

/** A discovered repository of the workspace's plan. */
export async function addPlanRepository(
  db: DatabaseExecutor,
  seeded: SeededWorkspace,
  input: { readonly githubRepositoryId: number; readonly fullName: string },
): Promise<string> {
  const row = await db
    .insertInto('sdk_setup_plan_repositories')
    .values({
      org_id: seeded.orgId,
      workspace_id: seeded.workspaceId,
      plan_id: seeded.planId,
      github_repository_id: String(input.githubRepositoryId),
      full_name: input.fullName,
      default_branch: 'main',
      status: 'discovered',
      discovered_commit: 'a'.repeat(40),
      created_by: seeded.userId,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

/** A one-server snapshot, as a start freezes one. */
export function snapshotOf(input: {
  readonly planId: string;
  readonly planRepositoryId: string;
  readonly githubRepositoryId: number;
  readonly fullName: string;
}): SdkSetupPlanSnapshot {
  return {
    planId: input.planId,
    planRepositoryId: input.planRepositoryId,
    githubRepositoryId: String(input.githubRepositoryId),
    fullName: input.fullName,
    defaultBranch: 'main',
    discoveredCommit: 'a'.repeat(40),
    instructionPackVersion: '0.5.1',
    services: [
      {
        appPath: '.',
        kind: 'server',
        framework: 'Fastify',
        manifestPath: 'package.json',
        sdk: 'agentrail-node',
        sdkVersion: '0.5.1',
        existingSdkRange: null,
        serviceName: 'api',
        hosts: ['api.example.com'],
        firstParty: [],
        sessionCookieDomain: null,
        source: {
          id: null,
          kind: 'node',
          variables: ['AGENTRAIL_SECRET', 'AGENTRAIL_HASH_KEY'],
          publicKey: null,
        },
      },
    ],
    contracts: [],
    mergeOrder: [],
    siblingRepositories: [],
  };
}

const ENDED: readonly SdkSetupAttemptStatus[] = ['failed'];

/** An attempt row in the state named, with the fields its checks ask for. */
export async function insertAttempt(
  db: DatabaseExecutor,
  seeded: SeededWorkspace,
  planRepositoryId: string,
  input: {
    readonly status: SdkSetupAttemptStatus;
    readonly mode?: SdkSetupAttemptMode;
    readonly attemptNumber?: number;
    readonly createdAt?: Date;
    readonly statusChangedAt?: Date;
    readonly runnerId?: string;
    readonly leaseExpiresAt?: Date;
    readonly failure?: SdkSetupAttemptFailure;
    readonly pullRequest?: {
      readonly number: number;
      readonly state: SdkSetupPrState;
    };
    readonly snapshot?: SdkSetupPlanSnapshot;
  },
): Promise<string> {
  const mode = input.mode ?? 'cloud';
  const cloud = mode === 'cloud';
  const failed = ENDED.includes(input.status);
  const createdAt = input.createdAt ?? new Date();
  const repository = await db
    .selectFrom('sdk_setup_plan_repositories')
    .select(['github_repository_id', 'full_name'])
    .where('id', '=', planRepositoryId)
    .executeTakeFirstOrThrow();
  const row = await db
    .insertInto('sdk_setup_attempts')
    .values({
      org_id: seeded.orgId,
      workspace_id: seeded.workspaceId,
      plan_repository_id: planRepositoryId,
      attempt_number: input.attemptNumber ?? 1,
      mode,
      status: input.status,
      status_changed_at: input.statusChangedAt ?? createdAt,
      failure: failed ? (input.failure ?? 'agent_ended') : null,
      failure_sentence: failed ? 'It ended.' : null,
      plan_snapshot: JSON.stringify(
        input.snapshot ??
          snapshotOf({
            planId: seeded.planId,
            planRepositoryId,
            githubRepositoryId: Number(repository.github_repository_id),
            fullName: repository.full_name,
          }),
      ),
      model: cloud ? 'claude-sonnet-5-5' : null,
      time_budget_seconds: cloud ? 900 : null,
      runner_id:
        input.status === 'running' ? (input.runnerId ?? 'runner-a') : null,
      lease_expires_at:
        input.status === 'running'
          ? (input.leaseExpiresAt ?? new Date(Date.now() + 60_000))
          : null,
      ...(input.pullRequest
        ? {
            head_commit: 'b'.repeat(40),
            branch_name: 'agentrail/sdk-setup-plan',
            pr_number: input.pullRequest.number,
            pr_url: `https://github.example.com/${repository.full_name}/pull/${String(input.pullRequest.number)}`,
            pr_state: input.pullRequest.state,
            pr_state_at: createdAt,
          }
        : {}),
      report:
        input.status === 'reported' ? JSON.stringify({ services: [] }) : null,
      created_by: seeded.userId,
      created_at: createdAt,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

export function readAttempt(db: DatabaseExecutor, attemptId: string) {
  return db
    .selectFrom('sdk_setup_attempts')
    .selectAll()
    .where('id', '=', attemptId)
    .executeTakeFirstOrThrow();
}

/** Records what the attempt lifecycle sends, in order. */
export function recordedEvents() {
  const sent: { name: string; attemptId?: string }[] = [];
  return {
    sent,
    events: {
      workAvailable: () => {
        sent.push({ name: 'work.available' });
        return Promise.resolve();
      },
      attemptReported: (data: { attemptId: string }) => {
        sent.push({ name: 'attempt.reported', attemptId: data.attemptId });
        return Promise.resolve();
      },
    },
  };
}

/** The catalogue agent a setup container runs, as the catalogue sync writes it. */
export async function ensureSetupAgent(db: DatabaseExecutor): Promise<void> {
  await db
    .insertInto('simulation_agents')
    .values({
      name: 'claude-code',
      display_name: 'Claude Code',
      image_reference: 'registry.example.com/agents/claude-code',
      image_digest: `sha256:${'d'.repeat(64)}`,
    })
    .onConflict((conflict) => conflict.column('name').doNothing())
    .execute();
}

/** A Fastify server at the repository's root, as discovery records one. */
export async function addServerService(
  db: DatabaseExecutor,
  seeded: SeededWorkspace,
  planRepositoryId: string,
): Promise<void> {
  await db
    .insertInto('sdk_setup_services')
    .values({
      org_id: seeded.orgId,
      workspace_id: seeded.workspaceId,
      plan_repository_id: planRepositoryId,
      app_path: '.',
      kind: 'server',
      runtime: 'javascript',
      framework: 'Fastify',
      manifest_path: 'package.json',
      service_name: 'api',
      hosts: ['api.example.com'],
      hosts_from: 'admin',
    })
    .execute();
}

/**
 * Another workspace of the same organization, with a GitHub connection and
 * a plan of its own: what proves a query filters by the workspace, and not
 * by the organization alone.
 */
export async function seedSiblingWorkspace(
  db: DatabaseExecutor,
  of: SeededWorkspace,
): Promise<SeededWorkspace> {
  const workspace = await workspaceBuilder({
    orgId: of.orgId,
    createdBy: of.userId,
  }).insert(db);
  return seedWorkspace(db, { graph: { ...of.graph, workspace } });
}
