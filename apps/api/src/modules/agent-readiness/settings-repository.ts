import type {
  AgentReadinessSettings,
  DatabaseExecutor,
  Selectable,
} from '@agentrail/db';

import type { AgentReadinessUrlKind } from '@agentrail/contracts';

export type SettingsRow = Selectable<AgentReadinessSettings>;

interface Scope {
  readonly orgId: string;
  readonly workspaceId: string;
}

export function findSettings(
  executor: DatabaseExecutor,
  scope: Scope,
): Promise<SettingsRow | undefined> {
  return executor
    .selectFrom('agent_readiness_settings')
    .selectAll()
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .executeTakeFirst();
}

/** In the order they were added, which is the order a scan is given them. */
export function findSettingUrls(executor: DatabaseExecutor, scope: Scope) {
  return (
    executor
      .selectFrom('agent_readiness_setting_urls')
      .selectAll()
      .where('org_id', '=', scope.orgId)
      .where('workspace_id', '=', scope.workspaceId)
      // `agent_readiness_setting_urls_kind_check`: the website is never a row.
      .$narrowType<{ kind: AgentReadinessUrlKind }>()
      .orderBy('created_at')
      .orderBy('id')
      .execute()
  );
}

export async function findWebsiteUrl(
  executor: DatabaseExecutor,
  scope: Scope,
): Promise<string> {
  const row = await executor
    .selectFrom('workspaces')
    .select('website_url')
    .where('org_id', '=', scope.orgId)
    .where('id', '=', scope.workspaceId)
    .executeTakeFirstOrThrow();
  return row.website_url;
}

export async function upsertSettings(
  executor: DatabaseExecutor,
  input: Scope & {
    readonly enabled: boolean;
    readonly intervalDays: number;
    readonly updatedBy: string;
    readonly now: Date;
  },
): Promise<void> {
  await executor
    .insertInto('agent_readiness_settings')
    .values({
      org_id: input.orgId,
      workspace_id: input.workspaceId,
      enabled: input.enabled,
      interval_days: input.intervalDays,
      updated_by: input.updatedBy,
      created_at: input.now,
      updated_at: input.now,
    })
    .onConflict((conflict) =>
      conflict.columns(['org_id', 'workspace_id']).doUpdateSet({
        enabled: input.enabled,
        interval_days: input.intervalDays,
        updated_by: input.updatedBy,
        updated_at: input.now,
      }),
    )
    .execute();
}

/**
 * The saved list becomes exactly `urls`. A URL kept from the last save keeps
 * its row, and so its id, which is the surface id every later scan gives it.
 */
export async function replaceSettingUrls(
  executor: DatabaseExecutor,
  input: Scope & {
    readonly urls: ReadonlyArray<{
      readonly kind: AgentReadinessUrlKind;
      readonly url: string;
    }>;
    readonly now: Date;
  },
): Promise<void> {
  let removal = executor
    .deleteFrom('agent_readiness_setting_urls')
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId);
  if (input.urls.length > 0) {
    removal = removal.where(
      'url',
      'not in',
      input.urls.map((entry) => entry.url),
    );
  }
  await removal.execute();
  if (input.urls.length === 0) return;
  await executor
    .insertInto('agent_readiness_setting_urls')
    .values(
      input.urls.map((entry) => ({
        org_id: input.orgId,
        workspace_id: input.workspaceId,
        kind: entry.kind,
        url: entry.url,
        created_at: input.now,
      })),
    )
    .onConflict((conflict) =>
      conflict
        .columns(['org_id', 'workspace_id', 'url'])
        .doUpdateSet((update) => ({ kind: update.ref('excluded.kind') })),
    )
    .execute();
}
