import type { DatabaseExecutor } from '@agentrail/db';

interface Scope {
  readonly orgId: string;
  readonly workspaceId: string;
}

/**
 * The workspace's API surfaces (their brand entity keys) that hold a live
 * test key: what a run can be given (`keyPlacementOf`). A company we could
 * not get into holds none (checkpoint 5's Mailer).
 */
export async function listHeldKeySurfaces(
  executor: DatabaseExecutor,
  scope: Scope,
): Promise<ReadonlySet<string>> {
  const rows = await executor
    .selectFrom('simulation_test_credentials as credential')
    .innerJoin('brand_entities as surface', (join) =>
      join
        .onRef('surface.org_id', '=', 'credential.org_id')
        .onRef('surface.workspace_id', '=', 'credential.workspace_id')
        .onRef('surface.id', '=', 'credential.surface_entity_id'),
    )
    .select('surface.key')
    .where('credential.org_id', '=', scope.orgId)
    .where('credential.workspace_id', '=', scope.workspaceId)
    .where('credential.kind', '=', 'api_key')
    .where('credential.deleted_at', 'is', null)
    .where('surface.kind', '=', 'api')
    .execute();
  return new Set(rows.map(({ key }) => key));
}
