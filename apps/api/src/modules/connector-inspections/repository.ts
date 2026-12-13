import {
  sql,
  type ConnectorInspectionOutcome,
  type DatabaseExecutor,
  type PluginPlatform,
} from '@agentrail/db';

import type { TimestampIdCursor } from '../../domain/keyset-cursor.js';
import { InvariantViolationError } from '../../errors/index.js';

/**
 * Kysely queries over `connector_inspections` and `connector_oauth_clients`.
 *
 * A customer's read or request carries both scope predicates. A runner holds
 * no tenant (agentrail/packages/db/AGENTS.md, work distribution), so its claim reads
 * queued inspections across tenants in undeleted workspaces of active
 * organizations, its heartbeat and report lock one by its own server-minted
 * id, and every write after takes both predicates from the locked row; the
 * lease sweep reads running inspections by expiry alone.
 */

interface Scope {
  readonly orgId: string;
  readonly workspaceId: string;
}

const READ_COLUMNS = [
  'id',
  'plugin_id',
  'platform',
  'state',
  'outcome',
  'results',
  'created_at',
  'finished_at',
] as const;

export function insertInspection(
  executor: DatabaseExecutor,
  input: Scope & {
    readonly pluginId: string;
    /** Null for the daily re-check, which nobody asked for. */
    readonly requestedBy: string | null;
    readonly platform: PluginPlatform;
    readonly serverUrl: string;
    readonly surfaceId: string | null;
  },
) {
  return (
    executor
      .insertInto('connector_inspections')
      .values({
        org_id: input.orgId,
        workspace_id: input.workspaceId,
        plugin_id: input.pluginId,
        requested_by: input.requestedBy,
        trigger: input.requestedBy === null ? 'daily' : 'person',
        platform: input.platform,
        server_url: input.serverUrl,
        surface_id: input.surfaceId,
      })
      // One check at a time per plugin: a request racing another finds its row.
      .onConflict((conflict) =>
        conflict
          .columns(['org_id', 'workspace_id', 'plugin_id'])
          .where('state', 'in', ['queued', 'running'])
          .doNothing(),
      )
      .returning(READ_COLUMNS)
      .executeTakeFirst()
  );
}

/** The plugin's queued or running inspection, if there is one. */
export function findActiveInspection(
  executor: DatabaseExecutor,
  input: Scope & { readonly pluginId: string },
) {
  return executor
    .selectFrom('connector_inspections')
    .select(READ_COLUMNS)
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('plugin_id', '=', input.pluginId)
    .where('state', 'in', ['queued', 'running'])
    .executeTakeFirst();
}

export function findInspection(
  executor: DatabaseExecutor,
  input: Scope & { readonly pluginId: string; readonly id: string },
) {
  return executor
    .selectFrom('connector_inspections')
    .select(READ_COLUMNS)
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('plugin_id', '=', input.pluginId)
    .where('id', '=', input.id)
    .executeTakeFirst();
}

/** One page of a plugin's inspections, newest first. */
export function listInspectionsPage(
  executor: DatabaseExecutor,
  input: Scope & {
    readonly pluginId: string;
    readonly cursor?: TimestampIdCursor;
    readonly limit: number;
  },
) {
  let query = executor
    .selectFrom('connector_inspections')
    .select(READ_COLUMNS)
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('plugin_id', '=', input.pluginId);
  if (input.cursor) {
    query = query.where(
      sql<boolean>`(created_at, id) < (${input.cursor.createdAt}::timestamptz, ${input.cursor.id}::uuid)`,
    );
  }
  return query
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .limit(input.limit)
    .execute();
}

/**
 * The oldest queued inspections, taken under a lease. `skip locked`, so two
 * runner hosts asking at once never take the same one.
 */
export function claimQueuedInspections(
  executor: DatabaseExecutor,
  input: {
    readonly runnerId: string;
    readonly limit: number;
    readonly leaseExpiresAt: Date;
    readonly now: Date;
  },
) {
  return executor
    .updateTable('connector_inspections')
    .set((eb) => ({
      state: 'running',
      runner_id: input.runnerId,
      lease_expires_at: input.leaseExpiresAt,
      updated_at: input.now,
      // How the runner signs in: the kind of the surface's test credential
      // now, which the assignment then decrypts.
      credential: eb
        .selectFrom('simulation_test_credentials as c')
        .select('c.kind')
        .whereRef('c.org_id', '=', 'connector_inspections.org_id')
        .whereRef('c.workspace_id', '=', 'connector_inspections.workspace_id')
        .whereRef(
          'c.surface_entity_id',
          '=',
          'connector_inspections.surface_id',
        )
        .where('c.deleted_at', 'is', null),
    }))
    .where(
      'id',
      'in',
      sql<string>`(
        select i.id from connector_inspections i
        join workspaces w on w.org_id = i.org_id and w.id = i.workspace_id
        join organizations o on o.id = w.org_id
        where i.state = 'queued' and w.deleted_at is null and o.status = 'active'
        order by i.created_at, i.id
        limit ${input.limit}
        for update of i skip locked
      )`,
    )
    .returning([
      'id',
      'org_id',
      'workspace_id',
      'plugin_id',
      'platform',
      'server_url',
      'surface_id',
      'credential',
    ])
    .execute();
}

/**
 * The inspections a runner host would hold a slot for now: each one queued
 * that the claim would hand out (in an undeleted workspace of an active
 * organization), and each one running. A queued inspection the claim never
 * hands out holds no machine.
 */
export async function countRunnerInspections(executor: DatabaseExecutor) {
  return executor
    .selectFrom('connector_inspections')
    .select([
      sql<number>`(count(*) filter (where state = 'queued'))::int`.as(
        'waiting',
      ),
      sql<number>`(count(*) filter (where state = 'running'))::int`.as(
        'running',
      ),
      sql<Date | null>`min(created_at) filter (where state = 'queued')`.as(
        'oldest',
      ),
    ])
    .where((eb) =>
      eb.or([
        eb('connector_inspections.state', '=', 'running'),
        eb.and([
          eb('connector_inspections.state', '=', 'queued'),
          eb.exists(
            eb
              .selectFrom('workspaces')
              .innerJoin(
                'organizations',
                'organizations.id',
                'workspaces.org_id',
              )
              .select(sql`1`.as('present'))
              .whereRef(
                'workspaces.org_id',
                '=',
                'connector_inspections.org_id',
              )
              .whereRef(
                'workspaces.id',
                '=',
                'connector_inspections.workspace_id',
              )
              .where('workspaces.deleted_at', 'is', null)
              .where('organizations.status', '=', 'active'),
          ),
        ]),
      ]),
    )
    .executeTakeFirstOrThrow();
}

/** A running inspection, locked, with its scope; none once it ended. */
export function lockRunningInspection(executor: DatabaseExecutor, id: string) {
  return executor
    .selectFrom('connector_inspections')
    .select([
      'id',
      'org_id',
      'workspace_id',
      'plugin_id',
      'platform',
      'server_url',
      'surface_id',
      'credential',
      'lease_expires_at',
      'created_at',
    ])
    .where('id', '=', id)
    .where('state', '=', 'running')
    .forUpdate()
    .executeTakeFirst();
}

export function extendInspectionLease(
  executor: DatabaseExecutor,
  input: Scope & {
    readonly id: string;
    readonly leaseExpiresAt: Date;
    readonly now: Date;
  },
) {
  return executor
    .updateTable('connector_inspections')
    .set({ lease_expires_at: input.leaseExpiresAt, updated_at: input.now })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.id)
    .where('state', '=', 'running')
    .execute();
}

/**
 * Ends a running inspection: `finished` with its results when the runner read
 * everything, `could_not_run` otherwise, with whatever it could score.
 */
export async function endInspection(
  executor: DatabaseExecutor,
  input: Scope & {
    readonly id: string;
    readonly outcome: ConnectorInspectionOutcome;
    readonly results: unknown;
    readonly tools: unknown;
    readonly now: Date;
  },
): Promise<void> {
  const ended = await executor
    .updateTable('connector_inspections')
    .set({
      state: input.outcome === 'inspected' ? 'finished' : 'could_not_run',
      outcome: input.outcome,
      runner_id: null,
      lease_expires_at: null,
      results: input.results === null ? null : JSON.stringify(input.results),
      tools: input.tools === null ? null : JSON.stringify(input.tools),
      finished_at: input.now,
      updated_at: input.now,
    })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.id)
    .where('state', 'in', ['queued', 'running'])
    .executeTakeFirst();
  if (ended.numUpdatedRows !== 1n)
    throw new InvariantViolationError(
      'Ending a submission check found it already ended.',
    );
}

/** A running inspection, unlocked: for the runner's persona question. */
export function findRunningInspection(executor: DatabaseExecutor, id: string) {
  return executor
    .selectFrom('connector_inspections')
    .select('id')
    .where('id', '=', id)
    .where('state', '=', 'running')
    .executeTakeFirst();
}

/** Running inspections whose lease ran out before `now`, oldest first. */
export function findExpiredInspections(
  executor: DatabaseExecutor,
  input: { readonly now: Date; readonly limit: number },
) {
  return executor
    .selectFrom('connector_inspections')
    .select('id')
    .where('state', '=', 'running')
    .where('lease_expires_at', '<', input.now)
    .orderBy('lease_expires_at')
    .limit(input.limit)
    .execute();
}

/**
 * Ends every inspection still queued `seconds` after it was asked for, in one
 * statement: a claim that locked a row first leaves it running.
 */
export function endUnclaimedInspections(
  executor: DatabaseExecutor,
  input: { readonly now: Date; readonly seconds: number },
) {
  return executor
    .updateTable('connector_inspections')
    .set({
      state: 'could_not_run',
      outcome: 'unclaimed',
      finished_at: input.now,
      updated_at: input.now,
    })
    .where('state', '=', 'queued')
    .where(
      'created_at',
      '<',
      sql<Date>`${input.now}::timestamptz - make_interval(secs => ${input.seconds})`,
    )
    .returning('id')
    .execute();
}

/**
 * The most OAuth clients one assignment carries. A plugin keeps one per
 * issuer, and a server rarely changes its authorization server; past this
 * the oldest are left out, and a check at that issuer registers again.
 */
export const OAUTH_CLIENT_LIMIT = 20;

/** A plugin's newest OAuth clients, secrets still encrypted. */
export function findOauthClients(
  executor: DatabaseExecutor,
  input: Scope & { readonly pluginId: string },
) {
  return executor
    .selectFrom('connector_oauth_clients')
    .select(['id', 'issuer', 'client_id', 'client_secret'])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('plugin_id', '=', input.pluginId)
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .limit(OAUTH_CLIENT_LIMIT)
    .execute();
}

/** A fresh row id, so a secret can be encrypted with it before the insert. */
export async function takeOauthClientId(
  executor: DatabaseExecutor,
): Promise<string> {
  const { rows } = await sql<{ id: string }>`select uuidv7() as id`.execute(
    executor,
  );
  const [first] = rows;
  if (first === undefined)
    throw new InvariantViolationError('select uuidv7() returned no row');
  return first.id;
}

/**
 * Keeps the client an inspection registered. A client already kept for the
 * issuer stays: the first one registered is the one every later check uses.
 */
export function insertOauthClient(
  executor: DatabaseExecutor,
  input: Scope & {
    readonly id: string;
    readonly pluginId: string;
    readonly issuer: string;
    readonly clientId: string;
    readonly clientSecret: string | null;
  },
) {
  return executor
    .insertInto('connector_oauth_clients')
    .values({
      id: input.id,
      org_id: input.orgId,
      workspace_id: input.workspaceId,
      plugin_id: input.pluginId,
      issuer: input.issuer,
      client_id: input.clientId,
      client_secret: input.clientSecret,
    })
    .onConflict((conflict) =>
      conflict
        .columns(['org_id', 'workspace_id', 'plugin_id', 'issuer'])
        .doNothing(),
    )
    .execute();
}

/**
 * The most live key pages read for a check's public pages, oldest first. A
 * vault's research writes a handful; past this the newest are not read.
 */
export const KEY_PAGE_LIMIT = 100;

/**
 * The workspace's public pages as its Brand Vault names them: its first
 * website entity's address and its docs' oldest live key pages, with what each
 * is for.
 */
export async function findPublicPageFacts(
  executor: DatabaseExecutor,
  scope: Scope,
) {
  // One after the other: this runs on the report's transaction too, where
  // two queries at once would share one connection.
  const website = await executor
    .selectFrom('brand_entities')
    .select('key')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('kind', '=', 'website')
    .orderBy('created_at')
    .orderBy('id')
    .limit(1)
    .executeTakeFirst();
  // Which page is which is read from the purpose research wrote, in the
  // service; the read is bounded here. Only the docs' key pages: a signed-in
  // web app's are sections an explore mapped (brand discovery), and its
  // "Help" is not the customer's public support page.
  const keyPages = await executor
    .selectFrom('brand_facts as fact')
    .innerJoin('brand_entities as entity', (join) =>
      join
        .onRef('entity.org_id', '=', 'fact.org_id')
        .onRef('entity.workspace_id', '=', 'fact.workspace_id')
        .onRef('entity.id', '=', 'fact.entity_id'),
    )
    .select('fact.value')
    .where('fact.org_id', '=', scope.orgId)
    .where('fact.workspace_id', '=', scope.workspaceId)
    .where('fact.attribute', '=', 'key_page')
    .where('fact.status', '=', 'live')
    .where('entity.kind', '=', 'docs')
    .orderBy('fact.created_at')
    .orderBy('fact.id')
    .limit(KEY_PAGE_LIMIT)
    .execute();
  return {
    website: website?.key ?? null,
    keyPages: keyPages.map((row) => row.value),
  };
}

/**
 * The plugin's newest finished check of this MCP server that read its whole
 * tools list: its id, the server it read and the tools as listed. A check of
 * a server the plugin used before is another server's list, so it never
 * answers. Through the plugin page's index, newest first.
 */
export function findLatestToolSnapshot(
  executor: DatabaseExecutor,
  input: Scope & { readonly pluginId: string; readonly serverUrl: string },
) {
  return executor
    .selectFrom('connector_inspections')
    .select(['id', 'server_url', 'tools'])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('plugin_id', '=', input.pluginId)
    .where('server_url', '=', input.serverUrl)
    .where('state', '=', 'finished')
    .where('tools', 'is not', null)
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .limit(1)
    .executeTakeFirst();
}
