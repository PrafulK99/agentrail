import type { DatabaseExecutor } from '@agentrail/db';

import { runBrowserSetup } from '../simulations/run-repository.js';

/**
 * What the persona reads about the attempt asking, by the attempt's own id,
 * as the gateway's usage report reads it: the id is server-minted, and what
 * names it here is the gateway, whose stamp proves it holds the secret that
 * signed the call's run token. The run and its workflow version are joined on
 * both scope predicates taken from the attempt's row rather than from the
 * caller. Undefined when no attempt has that id.
 *
 * The run's columns are the claim's own (`ClaimableRun`), so the persona can
 * rebuild the attempt's secrets the way the claim built them.
 */
export function findPersonaRun(
  executor: DatabaseExecutor,
  executionId: string,
) {
  return executor
    .selectFrom('simulation_executions')
    .innerJoin('simulation_runs', (join) =>
      join
        .onRef('simulation_runs.org_id', '=', 'simulation_executions.org_id')
        .onRef(
          'simulation_runs.workspace_id',
          '=',
          'simulation_executions.workspace_id',
        )
        .onRef('simulation_runs.id', '=', 'simulation_executions.run_id'),
    )
    .leftJoin('workflow_versions', (join) =>
      join
        .onRef('workflow_versions.org_id', '=', 'simulation_runs.org_id')
        .onRef(
          'workflow_versions.workspace_id',
          '=',
          'simulation_runs.workspace_id',
        )
        .onRef(
          'workflow_versions.id',
          '=',
          'simulation_runs.workflow_version_id',
        ),
    )
    .select([
      'simulation_executions.id as execution_id',
      'simulation_executions.started_at as execution_started_at',
      'simulation_runs.id',
      'simulation_runs.org_id',
      'simulation_runs.workspace_id',
      'simulation_runs.prompt_text',
      'simulation_runs.agent_id',
      'simulation_runs.agent_image_digest',
      'simulation_runs.provider',
      'simulation_runs.model',
      'simulation_runs.prepared_image_reference',
      'simulation_runs.prepared_image_digest',
      'simulation_runs.repository_commit',
      'simulation_runs.time_budget_seconds',
      'simulation_runs.run_kind',
      'simulation_runs.workflow_version_id',
      'simulation_runs.target_surface',
      'simulation_runs.byok_provider_credential_id',
      'simulation_runs.brand_vault_version_id',
      'simulation_runs.product_key',
      'simulation_runs.mcp_setting',
      'simulation_runs.key_placement',
      'simulation_runs.test_id',
      'simulation_runs.test_side',
      'workflow_versions.product_start',
      runBrowserSetup.as('browser_setup'),
    ])
    .where('simulation_executions.id', '=', executionId)
    .executeTakeFirst();
}

type Attempt = {
  readonly orgId: string;
  readonly workspaceId: string;
  readonly runId: string;
  readonly executionId: string;
};

/**
 * Locks the attempt's row, so two of its actions reserved at once take
 * different numbers.
 */
export async function lockAttempt(
  executor: DatabaseExecutor,
  attempt: Attempt,
) {
  await executor
    .selectFrom('simulation_executions')
    .select('id')
    .where('org_id', '=', attempt.orgId)
    .where('workspace_id', '=', attempt.workspaceId)
    .where('id', '=', attempt.executionId)
    .forUpdate()
    .executeTakeFirstOrThrow();
}

/**
 * The persona answered the attempt's driver with a failure: its first such
 * time is kept, and only while the attempt is open. One the report already
 * closed has its ending, which this cannot change.
 */
export async function recordPersonaFailure(
  executor: DatabaseExecutor,
  input: Attempt & { readonly at: Date },
): Promise<void> {
  await executor
    .updateTable('simulation_executions')
    .set({ persona_failed_at: input.at, updated_at: input.at })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('run_id', '=', input.runId)
    .where('id', '=', input.executionId)
    .where('ended_at', 'is', null)
    .where('persona_failed_at', 'is', null)
    .execute();
}

/** The storage keys of the attempt's simulated-user files so far. */
export async function findSimulatedUserKeys(
  executor: DatabaseExecutor,
  attempt: Attempt,
): Promise<string[]> {
  const rows = await executor
    .selectFrom('simulation_artifacts')
    .select('storage_key')
    .where('org_id', '=', attempt.orgId)
    .where('workspace_id', '=', attempt.workspaceId)
    .where('execution_id', '=', attempt.executionId)
    .where('kind', '=', 'simulated_user')
    .execute();
  return rows.map((row) => row.storage_key);
}

export async function insertSimulatedUserArtifact(
  executor: DatabaseExecutor,
  input: Attempt & {
    readonly storageKey: string;
    readonly byteCount: bigint;
    readonly sha256: string;
  },
): Promise<void> {
  await executor
    .insertInto('simulation_artifacts')
    .values({
      org_id: input.orgId,
      workspace_id: input.workspaceId,
      run_id: input.runId,
      execution_id: input.executionId,
      kind: 'simulated_user',
      storage_key: input.storageKey,
      byte_count: input.byteCount,
      sha256: input.sha256,
    })
    .execute();
}

/** A reserved file whose write failed: its number is given up. */
export async function deleteSimulatedUserArtifact(
  executor: DatabaseExecutor,
  input: Attempt & { readonly storageKey: string },
): Promise<void> {
  await executor
    .deleteFrom('simulation_artifacts')
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('execution_id', '=', input.executionId)
    .where('kind', '=', 'simulated_user')
    .where('storage_key', '=', input.storageKey)
    .execute();
}
