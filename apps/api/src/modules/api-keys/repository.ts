import {
  sql,
  type ApiKeyPermission,
  type DatabaseExecutor,
} from '@agentrail/db';

interface Scope {
  readonly orgId: string;
  readonly workspaceId: string;
}

/**
 * A workspace holds a handful of keys; the list is still bounded, as every
 * list query is.
 */
const API_KEY_LIST_LIMIT = 1_000;

/** The driver reads an enum array as text unless it is cast to `text[]`. */
const permissions = sql<ApiKeyPermission[]>`api_keys.permissions::text[]`.as(
  'permissions',
);

const summaryColumns = [
  'api_keys.id',
  'api_keys.name',
  'api_keys.key_prefix',
  permissions,
  'api_keys.created_at',
  'api_keys.expires_at',
  'api_keys.last_used_at',
  'api_keys.revoked_at',
] as const;

/** The workspace's keys, revoked ones included, newest first. */
export function listApiKeys(executor: DatabaseExecutor, scope: Scope) {
  return executor
    .selectFrom('api_keys')
    .select(summaryColumns)
    .where('api_keys.org_id', '=', scope.orgId)
    .where('api_keys.workspace_id', '=', scope.workspaceId)
    .orderBy('api_keys.created_at', 'desc')
    .orderBy('api_keys.id', 'desc')
    .limit(API_KEY_LIST_LIMIT)
    .execute();
}

export function insertApiKey(
  executor: DatabaseExecutor,
  input: Scope & {
    readonly name: string;
    readonly keyPrefix: string;
    readonly keyHash: string;
    readonly permissions: readonly ApiKeyPermission[];
    readonly createdByUserId: string;
    readonly createdAt: Date;
    readonly expiresAt: Date | null;
  },
) {
  return executor
    .insertInto('api_keys')
    .values({
      org_id: input.orgId,
      workspace_id: input.workspaceId,
      name: input.name,
      key_prefix: input.keyPrefix,
      key_hash: input.keyHash,
      permissions: [...input.permissions],
      created_by_user_id: input.createdByUserId,
      created_at: input.createdAt,
      expires_at: input.expiresAt,
    })
    .returning(summaryColumns)
    .executeTakeFirstOrThrow();
}

/** One key of the workspace, locked for its revocation. */
export function lockApiKey(
  executor: DatabaseExecutor,
  scope: Scope,
  apiKeyId: string,
) {
  return executor
    .selectFrom('api_keys')
    .select(['api_keys.id', 'api_keys.revoked_at'])
    .where('api_keys.org_id', '=', scope.orgId)
    .where('api_keys.workspace_id', '=', scope.workspaceId)
    .where('api_keys.id', '=', apiKeyId)
    .forUpdate()
    .executeTakeFirst();
}

export async function revokeApiKey(
  executor: DatabaseExecutor,
  scope: Scope,
  input: {
    readonly apiKeyId: string;
    readonly revokedByUserId: string;
    readonly revokedAt: Date;
  },
) {
  await executor
    .updateTable('api_keys')
    .set({
      revoked_at: input.revokedAt,
      revoked_by_user_id: input.revokedByUserId,
    })
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', input.apiKeyId)
    .where('revoked_at', 'is', null)
    .returning('id')
    .executeTakeFirstOrThrow();
}

/**
 * The live key a presented secret's hash names, of an undeleted workspace of
 * an active organization. A tenant-scope exception: the request
 * names no tenant, and the hash is unique across tenants. The row's
 * `(org_id, workspace_id)` scopes everything the request does after it.
 */
export function findLiveApiKeyByHash(
  executor: DatabaseExecutor,
  keyHash: string,
) {
  return executor
    .selectFrom('api_keys')
    .innerJoin('workspaces', (join) =>
      join
        .onRef('workspaces.org_id', '=', 'api_keys.org_id')
        .onRef('workspaces.id', '=', 'api_keys.workspace_id'),
    )
    .innerJoin('organizations', 'organizations.id', 'api_keys.org_id')
    .select([
      'api_keys.id',
      'api_keys.org_id',
      'api_keys.workspace_id',
      permissions,
    ])
    .where('api_keys.key_hash', '=', keyHash)
    .where('api_keys.revoked_at', 'is', null)
    .where((eb) =>
      eb.or([
        eb('api_keys.expires_at', 'is', null),
        eb('api_keys.expires_at', '>', sql<Date>`now()`),
      ]),
    )
    .where('workspaces.deleted_at', 'is', null)
    .where('organizations.deleted_at', 'is', null)
    .where('organizations.status', '=', 'active')
    .executeTakeFirst();
}

/**
 * When the key was last used, written at most once a minute per key so a
 * busy key does not write on every request.
 */
export async function touchApiKeyLastUsed(
  executor: DatabaseExecutor,
  input: Scope & { readonly apiKeyId: string },
) {
  await executor
    .updateTable('api_keys')
    .set({ last_used_at: sql<Date>`now()` })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.apiKeyId)
    .where((eb) =>
      eb.or([
        eb('last_used_at', 'is', null),
        eb('last_used_at', '<', sql<Date>`now() - interval '1 minute'`),
      ]),
    )
    .execute();
}
