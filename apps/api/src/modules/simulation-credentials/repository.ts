import {
  sql,
  type DatabaseExecutor,
  type SimulationTestCredentialKind,
} from '@agentrail/db';

import type { TimestampIdCursor } from '../../domain/keyset-cursor.js';
import { InvariantViolationError } from '../../errors/index.js';

/**
 * Kysely queries over `simulation_test_credentials`. Every read and write
 * carries both scope predicates; a deleted row is never read back.
 */

interface Scope {
  readonly orgId: string;
  readonly workspaceId: string;
}

/** The kind of this workspace's Brand Vault entity, or none. */
export async function findSurfaceKind(
  executor: DatabaseExecutor,
  input: Scope & { readonly surfaceEntityId: string },
) {
  const row = await executor
    .selectFrom('brand_entities')
    .select('kind')
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.surfaceEntityId)
    .executeTakeFirst();
  return row?.kind;
}

/** The kind of the surface's live test credential, never its values. */
export async function findLiveCredentialKind(
  executor: DatabaseExecutor,
  input: Scope & { readonly surfaceEntityId: string },
) {
  const row = await executor
    .selectFrom('simulation_test_credentials')
    .select('kind')
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('surface_entity_id', '=', input.surfaceEntityId)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
  return row?.kind ?? null;
}

/** One page of the workspace's live credentials, oldest first. */
export function listLiveCredentialsPage(
  executor: DatabaseExecutor,
  input: Scope & {
    readonly cursor?: TimestampIdCursor;
    readonly limit: number;
  },
) {
  let query = executor
    .selectFrom('simulation_test_credentials')
    .select([
      'id',
      'created_at',
      'surface_entity_id',
      'kind',
      'login',
      'sign_in_url',
      'made_in_attempt_id',
    ])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('surface_entity_id', 'is not', null)
    .where('deleted_at', 'is', null);
  const cursor = input.cursor;
  if (cursor) {
    query = query.where((expression) =>
      expression.or([
        expression('created_at', '>', cursor.createdAt),
        expression.and([
          expression('created_at', '=', cursor.createdAt),
          expression('id', '>', cursor.id),
        ]),
      ]),
    );
  }
  return query
    .orderBy('created_at', 'asc')
    .orderBy('id', 'asc')
    .limit(input.limit)
    .execute();
}

/**
 * The surface's live credential, locked for a replace or a delete, with who
 * made it and what it holds, so a write can apply the maker rules.
 */
export function lockLiveCredential(
  executor: DatabaseExecutor,
  input: Scope & { readonly surfaceEntityId: string },
) {
  return executor
    .selectFrom('simulation_test_credentials')
    .select([
      'id',
      'kind',
      'login',
      'created_by',
      'made_in_attempt_id',
      'updated_at',
    ])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('surface_entity_id', '=', input.surfaceEntityId)
    .where('deleted_at', 'is', null)
    .forUpdate()
    .executeTakeFirst();
}

/**
 * Each surface's live credential, with its ciphertext, for a claim: one
 * statement. Each reference carries its own scope.
 */
export function findLiveCredentials(
  executor: DatabaseExecutor,
  refs: readonly (Scope & { readonly surfaceEntityId: string })[],
) {
  if (refs.length === 0) return Promise.resolve([]);
  const tuples = sql.join(
    refs.map(
      (ref) =>
        sql`(${ref.orgId}::uuid, ${ref.workspaceId}::uuid, ${ref.surfaceEntityId}::uuid)`,
    ),
  );
  return executor
    .selectFrom('simulation_test_credentials')
    .select([
      'id',
      'org_id',
      'workspace_id',
      'surface_entity_id',
      'kind',
      'secret',
      'login',
      'sign_in_url',
      'browser_state',
      'made_in_attempt_id',
      'created_at',
      'updated_at',
    ])
    .where(
      sql<boolean>`(org_id, workspace_id, surface_entity_id) in (${tuples})`,
    )
    .where('deleted_at', 'is', null)
    .execute();
}

/** The surface's live credential, with its ciphertext. */
export function findLiveCredential(
  executor: DatabaseExecutor,
  input: Scope & { readonly surfaceEntityId: string },
) {
  return executor
    .selectFrom('simulation_test_credentials')
    .select(['id', 'kind', 'secret', 'login', 'sign_in_url'])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('surface_entity_id', '=', input.surfaceEntityId)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
}

export interface CredentialValues {
  readonly kind: SimulationTestCredentialKind;
  /** Ciphertext, encrypted with the row's own id as additional data. */
  readonly secret: string | null;
  readonly login: string | null;
  readonly signInUrl: string | null;
}

/**
 * Who a row belongs to: the person who stored it, or the brand discovery
 * attempt that made it with the workspace's address. Exactly one (the
 * table's maker check).
 */
export type CredentialMaker =
  { readonly createdBy: string } | { readonly madeInAttemptId: string };

function makerColumns(maker: CredentialMaker) {
  return 'createdBy' in maker
    ? { created_by: maker.createdBy, made_in_attempt_id: null }
    : { created_by: null, made_in_attempt_id: maker.madeInAttemptId };
}

/**
 * A new row with its id chosen first, because the ciphertext's additional
 * data is that id.
 */
export async function insertCredential(
  executor: DatabaseExecutor,
  input: Scope & {
    readonly id: string;
    readonly surfaceEntityId: string;
    readonly values: CredentialValues;
    readonly maker: CredentialMaker;
    readonly now: Date;
  },
): Promise<void> {
  await executor
    .insertInto('simulation_test_credentials')
    .values({
      id: input.id,
      org_id: input.orgId,
      workspace_id: input.workspaceId,
      surface_entity_id: input.surfaceEntityId,
      kind: input.values.kind,
      secret: input.values.secret,
      login: input.values.login,
      sign_in_url: input.values.signInUrl,
      ...makerColumns(input.maker),
      created_at: input.now,
      updated_at: input.now,
    })
    .execute();
}

/**
 * A replace: the live row takes the new values and its maker. The stored
 * browser state described the old login, so it goes with it, unless the
 * caller kept the same login (`keepBrowserState`).
 */
export async function updateLiveCredential(
  executor: DatabaseExecutor,
  input: Scope & {
    readonly id: string;
    readonly values: CredentialValues;
    readonly maker: CredentialMaker;
    readonly keepBrowserState: boolean;
    readonly now: Date;
  },
): Promise<void> {
  await executor
    .updateTable('simulation_test_credentials')
    .set({
      kind: input.values.kind,
      secret: input.values.secret,
      login: input.values.login,
      sign_in_url: input.values.signInUrl,
      ...makerColumns(input.maker),
      ...(input.keepBrowserState ? {} : { browser_state: null }),
      updated_at: input.now,
    })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.id)
    .where('deleted_at', 'is', null)
    .execute();
}

/**
 * A delete keeps no secret, login, sign-in page or browser state. A delete
 * by brand discovery (our account is gone) names no person.
 */
export async function softDeleteCredential(
  executor: DatabaseExecutor,
  input: Scope & {
    readonly id: string;
    readonly fields: {
      readonly deleted_at: Date;
      readonly deleted_by: string | null;
      readonly updated_at: Date;
    };
  },
): Promise<void> {
  await executor
    .updateTable('simulation_test_credentials')
    .set({
      ...input.fields,
      secret: null,
      login: null,
      sign_in_url: null,
      browser_state: null,
    })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.id)
    .where('deleted_at', 'is', null)
    .execute();
}

/**
 * Stores the signed-in browser state on a live login row (its ciphertext).
 * A saved state is a renewal of access, so `updated_at` moves.
 */
export async function setBrowserState(
  executor: DatabaseExecutor,
  input: Scope & {
    readonly id: string;
    readonly browserState: string;
    readonly now: Date;
  },
): Promise<void> {
  await executor
    .updateTable('simulation_test_credentials')
    .set({ browser_state: input.browserState, updated_at: input.now })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.id)
    .where('deleted_at', 'is', null)
    .execute();
}

/**
 * A run found the login's stored browser state stale: the state is cleared,
 * only while it is the one the run was given -- still there, and not saved
 * since the run's attempt started (a save moves `updated_at`). `updated_at`
 * is left as it is on purpose: a cleared state is not a change of the login, so a getting in already under way still saves
 * onto it. True when this call cleared it.
 */
export async function clearStaleBrowserState(
  executor: DatabaseExecutor,
  input: Scope & { readonly id: string; readonly givenBefore: Date },
): Promise<boolean> {
  const cleared = await executor
    .updateTable('simulation_test_credentials')
    .set({ browser_state: null })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.id)
    .where('deleted_at', 'is', null)
    .where('browser_state', 'is not', null)
    .where('updated_at', '<=', input.givenBefore)
    .returning('id')
    .execute();
  return cleared.length > 0;
}

/**
 * What the attempts that made keys said of how each is supplied: each
 * report's last `saved` entry for the surface,
 * one statement for a claim. A ref whose attempt saved nothing there is
 * absent from the answer.
 */
export async function findSavedHowSupplied(
  executor: DatabaseExecutor,
  refs: readonly (Scope & {
    readonly attemptId: string;
    readonly surfaceEntityId: string;
  })[],
): Promise<
  {
    readonly attemptId: string;
    readonly surfaceEntityId: string;
    readonly howSupplied: unknown;
  }[]
> {
  if (refs.length === 0) return [];
  const tuples = sql.join(
    refs.map(
      (ref) =>
        sql`(${ref.orgId}::uuid, ${ref.workspaceId}::uuid, ${ref.attemptId}::uuid, ${ref.surfaceEntityId})`,
    ),
  );
  const rows = await sql<{
    attempt_id: string;
    surface_entity_id: string;
    how_supplied: unknown;
  }>`
    select distinct on (attempt.id, saved.entry ->> 'surfaceEntityId')
      attempt.id as attempt_id,
      saved.entry ->> 'surfaceEntityId' as surface_entity_id,
      saved.entry -> 'howSupplied' as how_supplied
    from brand_attempts attempt
    cross join lateral jsonb_array_elements(attempt.report::jsonb -> 'saved')
      with ordinality as saved(entry, n)
    where (attempt.org_id, attempt.workspace_id, attempt.id, saved.entry ->> 'surfaceEntityId')
      in (${tuples})
    order by attempt.id, saved.entry ->> 'surfaceEntityId', saved.n desc
  `.execute(executor);
  return rows.rows.map((row) => ({
    attemptId: row.attempt_id,
    surfaceEntityId: row.surface_entity_id,
    howSupplied: row.how_supplied,
  }));
}

/**
 * The login surface the attempt that made a sign-in token saved beside it:
 * its report's last `saved` login entry. Getting in renews
 * a token by signing in there. Undefined when it saved none.
 */
export async function findSavedLoginSurface(
  executor: DatabaseExecutor,
  input: Scope & { readonly attemptId: string },
): Promise<string | undefined> {
  const row = await executor
    .selectFrom('brand_attempts')
    .select(
      sql<
        string | null
      >`(select saved.entry ->> 'surfaceEntityId' from jsonb_array_elements(report::jsonb -> 'saved') with ordinality as saved(entry, n) where saved.entry ->> 'kind' in ('login', 'emailed_code') order by saved.n desc limit 1)`.as(
        'surface_entity_id',
      ),
    )
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.attemptId)
    .executeTakeFirst();
  return row?.surface_entity_id ?? undefined;
}

/** The surface's live login's id and its stored state's ciphertext, if any. */
export function findLiveBrowserState(
  executor: DatabaseExecutor,
  input: Scope & { readonly surfaceEntityId: string },
) {
  return executor
    .selectFrom('simulation_test_credentials')
    .select(['id', 'browser_state'])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('surface_entity_id', '=', input.surfaceEntityId)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
}

/** A new row's id, taken before its secret is encrypted with it. */
export async function takeCredentialId(
  executor: DatabaseExecutor,
): Promise<string> {
  const row = await sql<{ id: string }>`select uuidv7() as id`.execute(
    executor,
  );
  const [first] = row.rows;
  if (first === undefined)
    throw new InvariantViolationError('select uuidv7() returned no row');
  return first.id;
}

/** Manual workspace API keys (`surface_entity_id IS NULL`), newest first. */
export function listLiveManualCredentials(
  executor: DatabaseExecutor,
  scope: Scope,
) {
  return executor
    .selectFrom('simulation_test_credentials')
    .select([
      'id',
      'name',
      'env_var',
      'target_hosts',
      'created_at',
      'updated_at',
    ])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('surface_entity_id', 'is', null)
    .where('deleted_at', 'is', null)
    .orderBy('created_at', 'desc')
    .limit(100)
    .execute();
}

export function lockLiveManualCredential(
  executor: DatabaseExecutor,
  scope: Scope,
  credentialId: string,
) {
  return executor
    .selectFrom('simulation_test_credentials')
    .select(['id', 'name', 'env_var', 'target_hosts'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', credentialId)
    .where('surface_entity_id', 'is', null)
    .where('deleted_at', 'is', null)
    .forUpdate()
    .executeTakeFirst();
}

export function insertManualCredential(
  executor: DatabaseExecutor,
  input: Scope & {
    readonly id: string;
    readonly name: string;
    readonly envVar: string;
    readonly targetHosts: readonly string[];
    readonly secret: string;
    readonly createdBy: string;
    readonly now: Date;
  },
) {
  return executor
    .insertInto('simulation_test_credentials')
    .values({
      id: input.id,
      org_id: input.orgId,
      workspace_id: input.workspaceId,
      surface_entity_id: null,
      kind: 'api_key',
      name: input.name,
      env_var: input.envVar,
      target_hosts: [...input.targetHosts],
      secret: input.secret,
      login: null,
      sign_in_url: null,
      created_by: input.createdBy,
      made_in_attempt_id: null,
      created_at: input.now,
      updated_at: input.now,
    })
    .returning(['id', 'name', 'env_var', 'target_hosts'])
    .executeTakeFirstOrThrow();
}

export function updateManualCredential(
  executor: DatabaseExecutor,
  scope: Scope,
  credentialId: string,
  fields: {
    readonly name?: string;
    readonly env_var?: string;
    readonly target_hosts?: string[];
    readonly secret?: string;
    readonly updated_at: Date;
  },
) {
  return executor
    .updateTable('simulation_test_credentials')
    .set(fields)
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', credentialId)
    .where('surface_entity_id', 'is', null)
    .where('deleted_at', 'is', null)
    .returning(['id', 'name', 'env_var', 'target_hosts'])
    .executeTakeFirst();
}

export function softDeleteManualCredential(
  executor: DatabaseExecutor,
  scope: Scope,
  credentialId: string,
  fields: {
    readonly deleted_at: Date;
    readonly deleted_by: string | null;
    readonly updated_at: Date;
  },
) {
  return executor
    .updateTable('simulation_test_credentials')
    .set({
      ...fields,
      secret: null,
      name: null,
      env_var: null,
      target_hosts: [],
    })
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', credentialId)
    .where('surface_entity_id', 'is', null)
    .where('deleted_at', 'is', null)
    .returning(['id'])
    .executeTakeFirst();
}

export function findLiveManualCredentialsForWorkspaces(
  executor: DatabaseExecutor,
  scopes: readonly Scope[],
) {
  if (scopes.length === 0) return Promise.resolve([]);
  const unique = [
    ...new Map(scopes.map((s) => [`${s.orgId}/${s.workspaceId}`, s])).values(),
  ];
  const tuples = sql.join(
    unique.map((s) => sql`(${s.orgId}::uuid, ${s.workspaceId}::uuid)`),
  );
  return executor
    .selectFrom('simulation_test_credentials')
    .select([
      'id',
      'org_id',
      'workspace_id',
      'name',
      'env_var',
      'target_hosts',
      'secret',
    ])
    .where(sql<boolean>`(org_id, workspace_id) in (${tuples})`)
    .where('surface_entity_id', 'is', null)
    .where('deleted_at', 'is', null)
    .orderBy('created_at', 'asc')
    .execute();
}
