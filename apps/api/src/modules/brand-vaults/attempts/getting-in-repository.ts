import type {
  BrandEntityKind,
  DatabaseExecutor,
  Json,
  SimulationTestCredentialKind,
} from '@agentrail/db';

import {
  BRAND_ENTITY_KINDS,
  testCredentialKindsFor,
} from '@agentrail/contracts';

import type { AttemptScope } from './attempt-repository.js';

/** The entity kinds a test credential is stored on. */
const CREDENTIAL_SURFACE_KINDS = BRAND_ENTITY_KINDS.filter(
  (kind) => testCredentialKindsFor(kind).length > 0,
);

/**
 * The rows getting in decides from: the workspace's
 * website, the surfaces an account can live on, their live logins (kinds
 * and makers, never values), and the workspace's getting-in attempts. Every
 * read carries both scope predicates.
 */

/** A surface an account can live on, with the line it belongs to, if known. */
export interface GettingInSurface {
  readonly id: string;
  readonly kind: 'web_app' | 'sign_up';
  readonly key: string;
  /** The `belongs_to` product's key; null for a surface filed under none. */
  readonly productKey: string | null;
  /** Its live `name` fact, if any. */
  readonly name: string | null;
}

export interface GettingInCredential {
  readonly surfaceEntityId: string;
  readonly kind: SimulationTestCredentialKind;
  readonly login: string | null;
  readonly signInUrl: string | null;
  /** Ours when set: the attempt that made it. */
  readonly madeInAttemptId: string | null;
  readonly hasBrowserState: boolean;
}

export interface GettingInRow {
  readonly id: string;
  readonly productKey: string | null;
  readonly surface: string | null;
  readonly startedAt: Date;
  readonly endedAt: Date | null;
  readonly result: string | null;
  readonly failureCause: string | null;
  readonly report: Json | null;
}

/** The workspace's website, which getting in starts from at website entry. */
export async function findWebsite(
  executor: DatabaseExecutor,
  scope: AttemptScope,
): Promise<string | null> {
  const row = await executor
    .selectFrom('workspaces')
    .select('website_url')
    .where('org_id', '=', scope.orgId)
    .where('id', '=', scope.workspaceId)
    .executeTakeFirst();
  return row?.website_url ?? null;
}

/** The workspace's web app and sign-up surfaces, oldest first. */
export async function listGettingInSurfaces(
  executor: DatabaseExecutor,
  scope: AttemptScope,
): Promise<GettingInSurface[]> {
  const rows = await executor
    .selectFrom('brand_entities as surface')
    .leftJoin('brand_facts as owner', (join) =>
      join
        .onRef('owner.org_id', '=', 'surface.org_id')
        .onRef('owner.workspace_id', '=', 'surface.workspace_id')
        .onRef('owner.entity_id', '=', 'surface.id')
        .on('owner.attribute', '=', 'belongs_to')
        .on('owner.status', '=', 'live'),
    )
    .leftJoin('brand_entities as product', (join) =>
      join
        .onRef('product.org_id', '=', 'owner.org_id')
        .onRef('product.workspace_id', '=', 'owner.workspace_id')
        .onRef('product.id', '=', 'owner.value_entity_id'),
    )
    .leftJoin('brand_facts as name', (join) =>
      join
        .onRef('name.org_id', '=', 'surface.org_id')
        .onRef('name.workspace_id', '=', 'surface.workspace_id')
        .onRef('name.entity_id', '=', 'surface.id')
        .on('name.attribute', '=', 'name')
        .on('name.status', '=', 'live'),
    )
    .select([
      'surface.id',
      'surface.kind',
      'surface.key',
      'product.key as product_key',
      'name.value as name_value',
    ])
    .where('surface.org_id', '=', scope.orgId)
    .where('surface.workspace_id', '=', scope.workspaceId)
    .where('surface.kind', 'in', ['web_app', 'sign_up'])
    // Only a surface the record still states (a live fact on it) or that
    // holds a live credential (ours or a person's): one research retired can
    // no longer hold the workspace at refused, and one getting in saved a
    // login on before research found it still counts.
    .where((eb) =>
      eb.or([
        eb.exists(
          eb
            .selectFrom('brand_facts as fact')
            .select('fact.id')
            .whereRef('fact.org_id', '=', 'surface.org_id')
            .whereRef('fact.workspace_id', '=', 'surface.workspace_id')
            .whereRef('fact.entity_id', '=', 'surface.id')
            .where('fact.status', '=', 'live'),
        ),
        eb.exists(
          eb
            .selectFrom('simulation_test_credentials as credential')
            .select('credential.id')
            .whereRef('credential.org_id', '=', 'surface.org_id')
            .whereRef('credential.workspace_id', '=', 'surface.workspace_id')
            .whereRef('credential.surface_entity_id', '=', 'surface.id')
            .where('credential.deleted_at', 'is', null),
        ),
      ]),
    )
    .orderBy('surface.created_at')
    .orderBy('surface.id')
    .execute();
  // A surface with two live names or owners is listed once, with the first.
  const seen = new Map<string, GettingInSurface>();
  for (const row of rows) {
    if (seen.has(row.id)) continue;
    seen.set(row.id, {
      id: row.id,
      kind: row.kind as GettingInSurface['kind'],
      key: row.key,
      productKey: row.product_key,
      name: nameOf(row.name_value),
    });
  }
  return [...seen.values()];
}

/** A `name` fact's text: its value is `{ text }` (attribute-values.ts). */
function nameOf(value: Json | null): string | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return null;
  const text = (value as Record<string, Json>)['text'];
  return typeof text === 'string' ? text : null;
}

/** The workspace's live credentials: kinds and makers, never values. */
export async function listLiveCredentialKinds(
  executor: DatabaseExecutor,
  scope: AttemptScope,
): Promise<GettingInCredential[]> {
  const rows = await executor
    .selectFrom('simulation_test_credentials')
    .select([
      'surface_entity_id',
      'kind',
      'login',
      'sign_in_url',
      'made_in_attempt_id',
      'browser_state',
    ])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('surface_entity_id', 'is not', null)
    .where('deleted_at', 'is', null)
    .$narrowType<{ surface_entity_id: string }>()
    .execute();
  return rows.map((row) => ({
    surfaceEntityId: row.surface_entity_id,
    kind: row.kind,
    login: row.login,
    signInUrl: row.sign_in_url,
    madeInAttemptId: row.made_in_attempt_id,
    hasBrowserState: row.browser_state !== null,
  }));
}

/** The workspace's getting-in attempts, newest first. */
export async function listGettingInRows(
  executor: DatabaseExecutor,
  scope: AttemptScope,
): Promise<GettingInRow[]> {
  const rows = await executor
    .selectFrom('brand_attempts')
    .select([
      'id',
      'product_key',
      'surface',
      'started_at',
      'ended_at',
      'result',
      'failure_cause',
      'report',
    ])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('kind', '=', 'getting_in')
    .orderBy('started_at', 'desc')
    .orderBy('id', 'desc')
    .execute();
  return rows.map((row) => ({
    id: row.id,
    productKey: row.product_key,
    surface: row.surface,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    result: row.result,
    failureCause: row.failure_cause,
    report: row.report,
  }));
}

/** When the workspace's Admin last closed the sign-up ask, if ever. */
export async function findSignUpAskDismissedAt(
  executor: DatabaseExecutor,
  scope: AttemptScope,
): Promise<Date | null> {
  const row = await executor
    .selectFrom('onboarding')
    .select('sign_up_ask_dismissed_at')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .executeTakeFirst();
  return row?.sign_up_ask_dismissed_at ?? null;
}

/**
 * The workspace's entities of a kind on one host: keyed by the host itself,
 * by a path on it (`mailer.example.com/login`, as research keys a web app), or by
 * its full https address (`https://mcp.mailer.example.com/mcp`, an MCP server).
 */
export function findSurfacesOnHost(
  executor: DatabaseExecutor,
  scope: AttemptScope,
  kind: BrandEntityKind,
  host: string,
): Promise<{ id: string }[]> {
  return executor
    .selectFrom('brand_entities')
    .select('id')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('kind', '=', kind)
    .where((eb) =>
      eb.or([
        eb('key', '=', host),
        eb('key', 'like', `${host}/%`),
        // A remote MCP server is keyed by its full address
        // (`https://mcp.mailer.example.com/mcp`, research's MCP reader).
        eb('key', '=', `https://${host}`),
        eb('key', 'like', `https://${host}/%`),
        // With a port: the saved surface's key drops it.
        eb('key', 'like', `https://${host}:%`),
      ]),
    )
    .execute();
}

/**
 * Whether the workspace has a surface that takes a credential (an API, an
 * MCP server, a web app or a sign-up surface: `testCredentialKindsFor`) and
 * has no live one, among the surfaces the record still states (a live
 * fact). A product with nothing to sign up for still needs a key or a login
 * shared when it has one of these.
 */
export async function hasSurfaceWithoutCredential(
  executor: DatabaseExecutor,
  scope: AttemptScope,
): Promise<boolean> {
  const row = await executor
    .selectFrom('brand_entities as surface')
    .select('surface.id')
    .where('surface.org_id', '=', scope.orgId)
    .where('surface.workspace_id', '=', scope.workspaceId)
    .where('surface.kind', 'in', [...CREDENTIAL_SURFACE_KINDS])
    // Only a surface the record still states: one research retired cannot
    // keep a workspace with nothing to sign up for at refused. One holding a
    // credential is left out below anyway.
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom('brand_facts as fact')
          .select('fact.id')
          .whereRef('fact.org_id', '=', 'surface.org_id')
          .whereRef('fact.workspace_id', '=', 'surface.workspace_id')
          .whereRef('fact.entity_id', '=', 'surface.id')
          .where('fact.status', '=', 'live'),
      ),
    )
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('simulation_test_credentials as credential')
            .select('credential.id')
            .whereRef('credential.org_id', '=', 'surface.org_id')
            .whereRef('credential.workspace_id', '=', 'surface.workspace_id')
            .whereRef('credential.surface_entity_id', '=', 'surface.id')
            .where('credential.deleted_at', 'is', null),
        ),
      ),
    )
    .limit(1)
    .executeTakeFirst();
  return row !== undefined;
}
