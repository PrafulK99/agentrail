import type { DatabaseExecutor } from '@agentrail/db';

/**
 * Feature-owned builders for the simulation catalogue and its runs.
 *
 * Defaults are minimal and deterministic, types derive from the schema, and
 * `insert` persists explicitly through the test-only executor. Nothing here is
 * a catalogue of builders for rows no test needs yet.
 */

let sequence = 0;
function nextValue(prefix: string): string {
  sequence += 1;
  return `${prefix}-${sequence}`;
}

/** 64 hex characters, distinct per call, so two agents never share a digest. */
function nextDigest(): string {
  sequence += 1;
  return `sha256:${sequence.toString(16).padStart(64, '0')}`;
}

export function simulationAgentBuilder(
  overrides: {
    name?: string;
    imageReference?: string;
    imageDigest?: string;
    deletedAt?: Date;
  } = {},
) {
  const name = overrides.name ?? nextValue('agent');
  const values = {
    name,
    display_name: name,
    image_reference: overrides.imageReference ?? `argus/run-${name}`,
    image_digest: overrides.imageDigest ?? nextDigest(),
    deleted_at: overrides.deletedAt ?? null,
    deleted_by: null,
  };

  return {
    build: () => ({ ...values }),
    insert: (executor: DatabaseExecutor) =>
      executor
        .insertInto('simulation_agents')
        .values(values)
        .returningAll()
        .executeTakeFirstOrThrow(),
  };
}

export function simulationAgentModelBuilder(input: {
  agentId: string;
  provider?: string;
  model?: string;
  deletedAt?: Date;
}) {
  const model = input.model ?? nextValue('model');
  const values = {
    agent_id: input.agentId,
    provider: input.provider ?? 'anthropic',
    model,
    display_name: model,
    deleted_at: input.deletedAt ?? null,
    deleted_by: null,
  };

  return {
    build: () => ({ ...values }),
    insert: (executor: DatabaseExecutor) =>
      executor
        .insertInto('simulation_agent_models')
        .values(values)
        .returningAll()
        .executeTakeFirstOrThrow(),
  };
}

/**
 * A queued run, already frozen, as launch would have left it.
 *
 * `createdAt` is settable because the claim is ordered by it: a test that
 * proves "oldest first" has to place runs in time, and waiting for the clock
 * to move is not a test.
 */
export function simulationRunBuilder(input: {
  orgId: string;
  workspaceId: string;
  agentId: string;
  agentName: string;
  agentImageDigest: string;
  agentModelId: string;
  createdBy: string;
  provider?: string;
  model?: string;
  promptText?: string;
  repositoryUrl?: string | null;
  repositoryRevision?: string | null;
  timeBudgetSeconds?: number;
  createdAt?: Date;
}) {
  const at = input.createdAt ?? new Date('2026-09-21T10:00:00.000Z');
  const values = {
    org_id: input.orgId,
    workspace_id: input.workspaceId,
    created_by: input.createdBy,
    prompt_text: input.promptText ?? 'do the thing',
    agent_id: input.agentId,
    agent_name: input.agentName,
    agent_image_digest: input.agentImageDigest,
    agent_model_id: input.agentModelId,
    provider: input.provider ?? 'anthropic',
    model: input.model ?? 'claude-opus-5',
    repository_url: input.repositoryUrl ?? null,
    repository_revision: input.repositoryRevision ?? null,
    time_budget_seconds: input.timeBudgetSeconds ?? 1800,
    // A baseline run links to nothing, so a run needs no workflow, scenario
    // or vault rows unless its test is about them.
    run_kind: 'baseline' as const,
    product_key: null,
    mcp_setting: 'found' as const,
    state: 'queued' as const,
    ending: null,
    ending_cause: null,
    ended_at: null,
    current_execution_id: null,
    created_at: at,
    updated_at: at,
  };

  return {
    build: () => ({ ...values }),
    insert: (executor: DatabaseExecutor) =>
      executor
        .insertInto('simulation_runs')
        .values(values)
        .returningAll()
        .executeTakeFirstOrThrow(),
  };
}

/**
 * An agent, one model behind it, and a queued run using both. Every row it
 * creates is named and returned, because a helper that hides what it wrote
 * makes the test that fails impossible to read.
 */
export async function insertQueuedRun(
  executor: DatabaseExecutor,
  input: {
    orgId: string;
    workspaceId: string;
    createdBy: string;
    /** The catalogue name, which picks the grammar a stored record is read by. */
    agentName?: string;
    provider?: string;
    createdAt?: Date;
    repositoryUrl?: string;
    repositoryRevision?: string;
    timeBudgetSeconds?: number;
  },
) {
  const agent = await simulationAgentBuilder(
    input.agentName === undefined ? {} : { name: input.agentName },
  ).insert(executor);
  const model = await simulationAgentModelBuilder({
    agentId: agent.id,
    ...(input.provider === undefined ? {} : { provider: input.provider }),
  }).insert(executor);
  const run = await simulationRunBuilder({
    orgId: input.orgId,
    workspaceId: input.workspaceId,
    createdBy: input.createdBy,
    agentId: agent.id,
    agentName: agent.name,
    agentImageDigest: agent.image_digest,
    agentModelId: model.id,
    provider: model.provider,
    model: model.model,
    ...(input.createdAt === undefined ? {} : { createdAt: input.createdAt }),
    ...(input.repositoryUrl === undefined
      ? {}
      : { repositoryUrl: input.repositoryUrl }),
    ...(input.repositoryRevision === undefined
      ? {}
      : { repositoryRevision: input.repositoryRevision }),
    ...(input.timeBudgetSeconds === undefined
      ? {}
      : { timeBudgetSeconds: input.timeBudgetSeconds }),
  }).insert(executor);

  return { agent, model, run } as const;
}

/** The Next.js starter the migration writes, the default an evaluation gets. */
export function seededStarter(executor: DatabaseExecutor) {
  return executor
    .selectFrom('simulation_starter_repositories')
    .selectAll()
    .where('name', '=', 'nextjs')
    .executeTakeFirstOrThrow();
}

/** One more starter, queued for its first build as registering one leaves it. */
export function insertStarter(executor: DatabaseExecutor, name?: string) {
  const key = name ?? nextValue('starter');
  return executor
    .insertInto('simulation_starter_repositories')
    .values({
      name: key,
      display_name: key,
      url: `https://github.com/acme/${key}`,
      ref: 'main',
      preparation_state: 'queued',
      preparation_must_build: true,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

/** A starter whose image a runner has built, as the build's report leaves it. */
export function markStarterBuilt(
  executor: DatabaseExecutor,
  input: { id: string; commit?: string },
) {
  return executor
    .updateTable('simulation_starter_repositories')
    .set({
      prepared_image_reference: 'registry.test/argus/prepared-repositories',
      prepared_image_digest: nextDigest(),
      prepared_commit: input.commit ?? 'a'.repeat(40),
      prepared_at: new Date('2026-09-21T08:00:00.000Z'),
      preparation_state: null,
      preparation_must_build: false,
    })
    .where('id', '=', input.id)
    .returningAll()
    .executeTakeFirstOrThrow();
}

/**
 * What a runner reports about its record, as runtime LLD 16's labelled
 * example: every part stored, no browser.
 */
export const reportedRecord = {
  parts: {
    stream: { state: 'complete' },
    stderr: { state: 'complete' },
    session: { state: 'complete' },
    workspace: { state: 'complete' },
    diff: { state: 'complete' },
    network: { state: 'complete' },
    setup: { state: 'complete' },
    state_read: { state: 'complete' },
    browser: { state: 'not_applicable' },
  },
  cpus: 2,
  memoryBytes: '8263819264',
} as const;

/** The stored `record_parts` of an attempt whose report said the above. */
export const storedRecordParts = JSON.stringify({
  ...reportedRecord.parts,
  simulated_user: { state: 'not_applicable' },
});

/** Both fingerprints an ended run carries, as hashes. */
export const endedRunFingerprints = {
  setup_fingerprint: 'a'.repeat(64),
  agent_fingerprint: 'b'.repeat(64),
} as const;

/**
 * A vault version and a workflow version linked to it, for a run that links
 * to them: what a gate run needs. `content` is stored as given, so a test
 * can store what the content contract would refuse.
 */
export async function insertWorkflowVersion(
  executor: DatabaseExecutor,
  input: {
    orgId: string;
    workspaceId: string;
    content: unknown;
  },
) {
  const vault = await executor
    .insertInto('brand_vault_versions')
    .values({ org_id: input.orgId, workspace_id: input.workspaceId })
    .returning('id')
    .executeTakeFirstOrThrow();
  const workflow = await executor
    .insertInto('workflows')
    .values({
      org_id: input.orgId,
      workspace_id: input.workspaceId,
      product_key: 'payouts',
      title: 'Create a payout',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const version = await executor
    .insertInto('workflow_versions')
    .values({
      org_id: input.orgId,
      workspace_id: input.workspaceId,
      workflow_id: workflow.id,
      version: 1,
      content: JSON.stringify(input.content),
      brand_vault_version_id: vault.id,
      product_start: 'none',
      status: 'gating',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return { workflowVersionId: version.id, brandVaultVersionId: vault.id };
}

/**
 * One provider call the credential gateway counted for an attempt: what
 * says its run reached its model, so judging judges it.
 */
export function insertProviderCall(
  executor: DatabaseExecutor,
  input: {
    orgId: string;
    workspaceId: string;
    runId: string;
    executionId: string;
  },
) {
  return executor
    .insertInto('simulation_execution_usage')
    .values({
      org_id: input.orgId,
      workspace_id: input.workspaceId,
      run_id: input.runId,
      execution_id: input.executionId,
      provider: 'anthropic',
      model: 'claude-opus-5',
      provider_calls: 1,
      input_tokens: 1_200,
      output_tokens: 300,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
}
