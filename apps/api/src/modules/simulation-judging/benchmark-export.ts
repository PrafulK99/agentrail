import { sql, type DatabaseExecutor } from '@agentrail/db';

import type { SnapshotReader } from '../brand-vaults/index.js';
import type { ExportedRun } from './benchmark-store.js';
import { namedProductsOf } from './names.js';

/**
 * The benchmark's export: every ended scenario run that
 * started, from today's runtime tables, with its current attempt, request,
 * agent and model, scenario kind, current code-decided outcome, and the
 * products of the vault version it stamped as judging names them, in
 * undeleted workspaces of active organizations. Gate and baseline runs are
 * left out. Operator work with no tenant, run through the
 * read-only production access: nothing it reads is returned to any tenant.
 */

interface ExportRow {
  readonly run_id: string;
  readonly org_id: string;
  readonly workspace_id: string;
  readonly execution_id: string;
  readonly prompt_text: string;
  readonly agent_name: string;
  readonly provider: string;
  readonly model: string;
  readonly scenario_kind: string | null;
  readonly brand_vault_version_id: string;
  readonly workspace_name: string;
  readonly outcome: ExportedRun['outcome'];
}

/** One page of runs in id order, after `after`. */
export async function listRunsToExport(
  executor: DatabaseExecutor,
  page: { readonly after: string | null; readonly limit: number },
): Promise<ExportRow[]> {
  const { rows } = await sql<ExportRow>`
    select r.id as run_id, r.org_id, r.workspace_id,
      r.current_execution_id as execution_id, r.prompt_text, r.agent_name,
      r.provider, r.model, r.scenario_kind::text as scenario_kind,
      r.brand_vault_version_id, w.name as workspace_name,
      (select d.outcome from simulation_data_points d
        where d.org_id = r.org_id and d.workspace_id = r.workspace_id
          and d.run_id = r.id and d.kind = 'outcome' and d.is_current
        limit 1) as outcome
    from simulation_runs r
    join workspaces w on w.org_id = r.org_id and w.id = r.workspace_id
      and w.deleted_at is null
    join organizations o on o.id = r.org_id and o.status = 'active'
    where r.run_kind = 'scenario'
      and r.state = 'ended'
      -- A test's side B saw a product that does not exist.
      and r.test_id is null
      and r.ending is distinct from 'could_not_start'
      and r.current_execution_id is not null
      and r.brand_vault_version_id is not null
      ${page.after === null ? sql`` : sql`and r.id > ${page.after}`}
    order by r.id
    limit ${page.limit}
  `.execute(executor);
  return rows;
}

/** A run as `runs.jsonl` holds it, its products read from its stamped snapshot. */
export async function exportedRunOf(
  row: ExportRow,
  snapshots: Pick<SnapshotReader, 'readVaultSnapshot'>,
): Promise<ExportedRun> {
  const snapshot = await snapshots.readVaultSnapshot(
    { orgId: row.org_id, workspaceId: row.workspace_id },
    row.brand_vault_version_id,
  );
  return {
    runId: row.run_id,
    executionId: row.execution_id,
    request: row.prompt_text,
    agent: row.agent_name,
    provider: row.provider,
    model: row.model,
    scenarioKind: row.scenario_kind,
    outcome: row.outcome,
    products: namedProductsOf(snapshot, row.workspace_name).map(
      ({ ref, ...product }) => ({
        key: ref.key,
        kind: ref.kind,
        names: [...product.names],
        aliases: [...product.aliases],
        hosts: [...product.hosts],
        apiScopes: [...product.apiScopes],
        packages: [...product.packages],
        binaries: [...product.binaries],
        servers: [...product.servers],
      }),
    ),
  };
}
