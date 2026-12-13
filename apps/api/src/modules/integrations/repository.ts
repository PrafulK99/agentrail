import {
  sql,
  type DatabaseExecutor,
  type IntegrationEndReason,
  type IntegrationProvider,
} from '@agentrail/db';

/**
 * `integration_connections`.
 * Every read and write filters by `org_id` and `workspace_id`, except two:
 * organization deletion's list, which is the whole organization's by nature,
 * and the live-account lookups below, which a signed vendor webhook and the
 * one-workspace rule need: they read by the exact `(provider, external_id)`
 * and return only the row's id, scope and status (agentrail/packages/db/AGENTS.md).
 */

export interface WorkspaceScope {
  orgId: string;
  workspaceId: string;
}

const listedColumns = [
  'integration_connections.id',
  'integration_connections.provider',
  'integration_connections.external_name',
  'integration_connections.status',
] as const;

/**
 * A workspace's live connections: at most one per vendor, kept that small by
 * the one-live-row-per-vendor index.
 */
export function listWorkspaceConnections(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
) {
  return executor
    .selectFrom('integration_connections')
    .select(listedColumns)
    .where('integration_connections.org_id', '=', scope.orgId)
    .where('integration_connections.workspace_id', '=', scope.workspaceId)
    .where('integration_connections.status', '<>', 'disconnected')
    .orderBy('integration_connections.provider')
    .orderBy('integration_connections.created_at', 'desc')
    .orderBy('integration_connections.id', 'desc')
    .execute();
}

export function findListedConnection(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { connectionId: string },
) {
  return executor
    .selectFrom('integration_connections')
    .select(listedColumns)
    .where('integration_connections.org_id', '=', input.orgId)
    .where('integration_connections.workspace_id', '=', input.workspaceId)
    .where('integration_connections.id', '=', input.connectionId)
    .executeTakeFirst();
}

/** The workspace's live connection to a vendor, if it has one. */
export function findLiveWorkspaceConnection(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { provider: IntegrationProvider },
) {
  return executor
    .selectFrom('integration_connections')
    .select(['id', 'external_id'])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('provider', '=', input.provider)
    .where('status', '<>', 'disconnected')
    .executeTakeFirst();
}

/** One connection with its stored credentials, for disconnecting or ending it. */
export function findConnectionWithCredentials(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { connectionId: string },
) {
  return executor
    .selectFrom('integration_connections')
    .select([
      'id',
      'org_id',
      'workspace_id',
      'provider',
      'external_id',
      'status',
      'access_token',
      'refresh_token',
      'access_token_expires_at',
    ])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.connectionId)
    .executeTakeFirst();
}

/**
 * The live row for a vendor account with what checking it needs: the
 * documented exception, for a signed notice that names the account and no
 * organization. Nothing it returns reaches a tenant.
 */
export function findLiveAccount(
  executor: DatabaseExecutor,
  input: { provider: IntegrationProvider; externalId: string },
) {
  return executor
    .selectFrom('integration_connections')
    .select([
      'id',
      'org_id',
      'workspace_id',
      'provider',
      'external_id',
      'status',
      'access_token',
      'refresh_token',
      'access_token_expires_at',
    ])
    .where('provider', '=', input.provider)
    .where('external_id', '=', input.externalId)
    .where('status', '<>', 'disconnected')
    .executeTakeFirst();
}

/**
 * One page of live connections to end: a deleted workspace's, filtered by
 * both scope columns, or a deleted organization's, across its workspaces.
 */
export function listLiveConnectionIdsPage(
  executor: DatabaseExecutor,
  input: {
    orgId: string;
    /** Absent when the whole organization is being deleted. */
    workspaceId: string | undefined;
    afterId: string | undefined;
    limit: number;
  },
) {
  let query = executor
    .selectFrom('integration_connections')
    .select(['id', 'workspace_id'])
    .where('org_id', '=', input.orgId)
    .where('status', '<>', 'disconnected');
  if (input.workspaceId !== undefined)
    query = query.where('workspace_id', '=', input.workspaceId);
  if (input.afterId !== undefined)
    query = query.where('id', '>', input.afterId);
  return query.orderBy('id').limit(input.limit).execute();
}

/** The live row for a vendor account, locked: the documented exception. */
export function lockLiveAccount(
  executor: DatabaseExecutor,
  input: { provider: IntegrationProvider; externalId: string },
) {
  return executor
    .selectFrom('integration_connections')
    .select(['id', 'org_id', 'workspace_id', 'status'])
    .where('provider', '=', input.provider)
    .where('external_id', '=', input.externalId)
    .where('status', '<>', 'disconnected')
    .forUpdate()
    .executeTakeFirst();
}

/** The id the row will have, so its tokens can be encrypted against it first. */
export async function newConnectionId(
  executor: DatabaseExecutor,
): Promise<string> {
  const { id } = await executor
    .selectNoFrom(sql<string>`uuidv7()`.as('id'))
    .executeTakeFirstOrThrow();
  return id;
}

/**
 * The stored (encrypted) tokens a vendor check read. A write that carries
 * them applies only while the row still holds those exact tokens: every
 * renewal re-encrypts with a fresh nonce, so a reconnect in the meantime
 * makes the check's answer stale and the write a no-op.
 */
export interface CheckedTokens {
  accessToken: string | null;
  refreshToken: string | null;
}

function stillHolds(checked: CheckedTokens) {
  return sql<boolean>`(integration_connections.access_token is not distinct from ${checked.accessToken}
    and integration_connections.refresh_token is not distinct from ${checked.refreshToken})`;
}

export interface StoredTokens {
  accessToken: string | null;
  refreshToken: string | null;
  accessTokenExpiresAt: Date | null;
}

export function insertConnection(
  executor: DatabaseExecutor,
  input: WorkspaceScope & {
    id: string;
    provider: IntegrationProvider;
    externalId: string;
    externalName: string;
    tokens: StoredTokens;
    status: 'connected' | 'paused';
    createdBy: string;
    now: Date;
  },
) {
  return executor
    .insertInto('integration_connections')
    .values({
      id: input.id,
      org_id: input.orgId,
      workspace_id: input.workspaceId,
      provider: input.provider,
      external_id: input.externalId,
      external_name: input.externalName,
      access_token: input.tokens.accessToken,
      refresh_token: input.tokens.refreshToken,
      access_token_expires_at: input.tokens.accessTokenExpiresAt,
      status: input.status,
      status_changed_at: input.now,
      // A person connected it; a paused install was suspended by no one.
      status_changed_by: input.status === 'connected' ? input.createdBy : null,
      created_by: input.createdBy,
      created_at: input.now,
      updated_at: input.now,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
}

/** Renewing a live connection replaces its tokens and name; nothing else. */
export function renewConnection(
  executor: DatabaseExecutor,
  input: WorkspaceScope & {
    connectionId: string;
    /** Absent when only the tokens renew. */
    externalName: string | undefined;
    tokens: StoredTokens;
    now: Date;
    /** Set by a vendor check: apply only while the row holds what it checked. */
    checkedTokens?: CheckedTokens;
  },
) {
  return executor
    .updateTable('integration_connections')
    .set({
      ...(input.externalName === undefined
        ? {}
        : { external_name: input.externalName }),
      access_token: input.tokens.accessToken,
      refresh_token: input.tokens.refreshToken,
      access_token_expires_at: input.tokens.accessTokenExpiresAt,
      updated_at: input.now,
    })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.connectionId)
    .where('status', '<>', 'disconnected')
    .where((expression) =>
      input.checkedTokens
        ? stillHolds(input.checkedTokens)
        : expression.lit(true),
    )
    .returning('id')
    .executeTakeFirst();
}

/**
 * Ends a connection: status, who and when from `buildStatusChange`, the
 * reason, and its credentials cleared in the same update. From either live
 * status, so a pause or resume that landed meanwhile cannot keep a removed
 * app's row live; a row another path already ended is left as it is and
 * nothing is returned.
 */
export function endConnection(
  executor: DatabaseExecutor,
  input: WorkspaceScope & {
    connectionId: string;
    lifecycle: {
      status: 'disconnected';
      status_changed_at: Date;
      status_changed_by: string | null;
      updated_at: Date;
    };
    endedByReason: IntegrationEndReason;
    /** Set by a vendor check: apply only while the row holds what it checked. */
    checkedTokens?: CheckedTokens;
  },
) {
  return executor
    .updateTable('integration_connections')
    .set({
      ...input.lifecycle,
      ended_by_reason: input.endedByReason,
      access_token: null,
      refresh_token: null,
      access_token_expires_at: null,
    })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.connectionId)
    .where('status', '<>', 'disconnected')
    .where((expression) =>
      input.checkedTokens
        ? stillHolds(input.checkedTokens)
        : expression.lit(true),
    )
    .returning('id')
    .executeTakeFirst();
}

/** Pauses or resumes a GitHub connection, only from the expected status. */
export function changeConnectionStatus(
  executor: DatabaseExecutor,
  input: WorkspaceScope & {
    connectionId: string;
    expectedStatus: 'connected' | 'paused';
    lifecycle: {
      status: 'connected' | 'paused';
      status_changed_at: Date;
      status_changed_by: string | null;
      updated_at: Date;
    };
    /** Set by a vendor check: apply only while the row holds what it checked. */
    checkedTokens?: CheckedTokens;
  },
) {
  return executor
    .updateTable('integration_connections')
    .set(input.lifecycle)
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.connectionId)
    .where('status', '=', input.expectedStatus)
    .where((expression) =>
      input.checkedTokens
        ? stillHolds(input.checkedTokens)
        : expression.lit(true),
    )
    .returning('id')
    .executeTakeFirst();
}

/** The workspace's connected Slack, its token and its journey-alert channel. */
export function findConnectedSlack(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
) {
  return executor
    .selectFrom('integration_connections')
    .select([
      'id',
      'external_id',
      'access_token',
      'refresh_token',
      'access_token_expires_at',
      'alert_channel_id',
      'alert_channel_name',
    ])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('provider', '=', 'slack')
    .where('status', '=', 'connected')
    .executeTakeFirst();
}

/** Sets or clears the journey-alert channel of a connected Slack. */
export function setSlackAlertChannel(
  executor: DatabaseExecutor,
  input: WorkspaceScope & {
    connectionId: string;
    channel: { id: string; name: string } | null;
    now: Date;
  },
) {
  return executor
    .updateTable('integration_connections')
    .set({
      alert_channel_id: input.channel?.id ?? null,
      alert_channel_name: input.channel?.name ?? null,
      updated_at: input.now,
    })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.connectionId)
    .where('provider', '=', 'slack')
    .where('status', '=', 'connected')
    .returning(['alert_channel_id', 'alert_channel_name'])
    .executeTakeFirst();
}
