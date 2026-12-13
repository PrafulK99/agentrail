import { sql, type DatabaseExecutor, type Json } from '@agentrail/db';

import {
  attemptSavedSchema,
  BRAND_ENTITY_KINDS,
  SIMULATION_SURFACES,
} from '@agentrail/contracts';
import { z } from 'zod';

import {
  ownedDomains,
  placeEntry,
  type RecordedAddress,
} from '../../../domain/product-hosts.js';
import type { AttemptScope } from './attempt-repository.js';

/**
 * The rows keys decides from and `attemptAccess`
 * reads (§17.2): the surfaces that can take a key, the workspace's keys
 * attempts, every host the record knows, and a surface's live credential
 * with when it was stored and which attempt made it. Values are never read
 * here; the credential service decrypts. Every read carries both scope
 * predicates.
 */

/** The entity kinds that are surfaces an agent uses. */
const SURFACE_ENTITY_KINDS = BRAND_ENTITY_KINDS.filter((kind) =>
  (SIMULATION_SURFACES as readonly string[]).includes(kind),
);

/** A surface a key can be made for, with the line it belongs to. */
export interface KeySurface {
  readonly id: string;
  readonly kind: 'api' | 'mcp_server';
  readonly key: string;
  /** The `belongs_to` product's key; null for a surface filed under none. */
  readonly productKey: string | null;
  /** An MCP server's live `sign_in` method; null for an API or none known. */
  readonly signIn: string | null;
}

export interface KeysRow {
  readonly id: string;
  readonly productKey: string | null;
  readonly surface: string | null;
  readonly startedAt: Date;
  readonly endedAt: Date | null;
  readonly result: string | null;
  readonly failureCause: string | null;
  /** The agent's reason for a `not_made`, from its report. */
  readonly notMadeReason: string | null;
}

/** The workspace's API and MCP server surfaces, oldest first. */
export async function listKeySurfaces(
  executor: DatabaseExecutor,
  scope: AttemptScope,
): Promise<KeySurface[]> {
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
    .leftJoin('brand_facts as sign_in', (join) =>
      join
        .onRef('sign_in.org_id', '=', 'surface.org_id')
        .onRef('sign_in.workspace_id', '=', 'surface.workspace_id')
        .onRef('sign_in.entity_id', '=', 'surface.id')
        .on('sign_in.attribute', '=', 'sign_in')
        .on('sign_in.status', '=', 'live'),
    )
    .select([
      'surface.id',
      'surface.kind',
      'surface.key',
      'product.key as product_key',
      'sign_in.value as sign_in_value',
    ])
    .where('surface.org_id', '=', scope.orgId)
    .where('surface.workspace_id', '=', scope.workspaceId)
    .where('surface.kind', 'in', ['api', 'mcp_server'])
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
  // A surface with two live owners or sign-ins is listed once, with the first.
  const seen = new Map<string, KeySurface>();
  for (const row of rows) {
    if (seen.has(row.id)) continue;
    seen.set(row.id, {
      id: row.id,
      kind: row.kind as KeySurface['kind'],
      key: row.key,
      productKey: row.product_key,
      signIn: fieldOf(row.sign_in_value, 'method'),
    });
  }
  return [...seen.values()];
}

/** A string field of a fact's object value (attribute-values.ts). */
export function fieldOf(value: Json | null, field: string): string | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return null;
  const text = (value as Record<string, Json>)[field];
  return typeof text === 'string' ? text : null;
}

/** The workspace's keys attempts, newest first. */
export async function listKeysRows(
  executor: DatabaseExecutor,
  scope: AttemptScope,
): Promise<KeysRow[]> {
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
      sql<string | null>`report->'agent'->>'notMadeReason'`.as(
        'not_made_reason',
      ),
    ])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('kind', '=', 'keys')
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
    notMadeReason: row.not_made_reason,
  }));
}

/**
 * Every host the record knows: each surface entity's key, and the website's.
 * A key is made on the product's dashboard and tested on its API, often two
 * hosts, so the attempt is given them all. Each is a place by the one rule (`placeEntry`): a surface under
 * a path on a host the company shares (github.com/acme/tool) is only that
 * path; on the company's own domains, the whole host.
 */
export async function listRecordHosts(
  executor: DatabaseExecutor,
  scope: AttemptScope,
): Promise<string[]> {
  const [entities, workspace, companyName] = await Promise.all([
    executor
      .selectFrom('brand_entities')
      .select(['kind', 'key'])
      .where('org_id', '=', scope.orgId)
      .where('workspace_id', '=', scope.workspaceId)
      .where('kind', 'in', [...SURFACE_ENTITY_KINDS, 'company'])
      .execute(),
    executor
      .selectFrom('workspaces')
      .select('website_url')
      .where('org_id', '=', scope.orgId)
      .where('id', '=', scope.workspaceId)
      .executeTakeFirst(),
    // The company's name as research read it, as the snapshot readers have
    // it: never the workspace's, which sign-up makes from the website's own
    // domain ("Github" for github.com/acme/tool).
    executor
      .selectFrom('brand_facts')
      .innerJoin('brand_entities', 'brand_entities.id', 'brand_facts.entity_id')
      .select('brand_facts.value')
      .where('brand_facts.org_id', '=', scope.orgId)
      .where('brand_facts.workspace_id', '=', scope.workspaceId)
      .where('brand_entities.org_id', '=', scope.orgId)
      .where('brand_entities.workspace_id', '=', scope.workspaceId)
      .where('brand_entities.kind', '=', 'company')
      .where('brand_facts.attribute', '=', 'name')
      .where('brand_facts.status', '=', 'live')
      // The first by id, as the snapshot lists a fact's values.
      .orderBy('brand_facts.id')
      .executeTakeFirst()
      .then((row) => {
        const value = row?.value;
        return typeof value === 'object' &&
          value !== null &&
          'text' in value &&
          typeof value.text === 'string'
          ? value.text
          : undefined;
      }),
  ]);
  const addresses: RecordedAddress[] = [
    ...entities
      .filter(({ kind }) => kind !== 'company')
      .map(({ kind, key }) => ({
        // An MCP server is keyed by its URL; its transport path (`/sse`) is
        // one of several it answers on (`/messages`, its OAuth routes), so
        // the server is its host, as a job's and an explore's hosts have it.
        address: kind === 'mcp_server' ? hostOfKey(key) : key,
        website: kind === 'website',
      })),
    ...(workspace?.website_url
      ? [{ address: workspace.website_url, website: true }]
      : []),
  ];
  const owned = ownedDomains(
    entities.filter(({ kind }) => kind === 'company').map(({ key }) => key),
    addresses,
    companyName,
  );
  return [
    ...new Set(
      addresses.flatMap((address) => {
        const entry = placeEntry(address, owned);
        return entry === undefined ? [] : [entry];
      }),
    ),
  ];
}

/** The keys of the workspace's documentation surfaces (kind `docs`). */
export async function listDocsKeys(
  executor: DatabaseExecutor,
  scope: AttemptScope,
): Promise<string[]> {
  const rows = await executor
    .selectFrom('brand_entities')
    .select('key')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('kind', '=', 'docs')
    .execute();
  return rows.map((row) => row.key);
}

/**
 * An entity key's host. Most keys are a host and an optional path
 * (`hostPathKey`); research keys a remote MCP server by its full URL
 * (`readers/mcp-server.ts`), whose host is the URL's.
 */
export function hostOfKey(key: string): string {
  if (URL.canParse(key)) return new URL(key).hostname;
  const slash = key.indexOf('/');
  return slash === -1 ? key : key.slice(0, slash);
}

/** A live fact's first value on an entity, newest first. */
export async function findLiveFactValue(
  executor: DatabaseExecutor,
  scope: AttemptScope & { readonly entityId: string },
  attribute: 'key_location' | 'key_variable',
): Promise<Json | null> {
  const row = await executor
    .selectFrom('brand_facts')
    .select('value')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('entity_id', '=', scope.entityId)
    .where('attribute', '=', attribute)
    .where('status', '=', 'live')
    .orderBy('created_at', 'desc')
    .executeTakeFirst();
  return row?.value ?? null;
}

/** A surface's live credential: who made it and when it last changed. */
export interface LiveCredentialStamp {
  readonly surfaceEntityId: string;
  readonly kind: string;
  readonly madeInAttemptId: string | null;
  readonly updatedAt: Date;
}

export async function findLiveCredentialStamp(
  executor: DatabaseExecutor,
  scope: AttemptScope & { readonly surfaceEntityId: string },
): Promise<LiveCredentialStamp | undefined> {
  const row = await executor
    .selectFrom('simulation_test_credentials')
    .select(['surface_entity_id', 'kind', 'made_in_attempt_id', 'updated_at'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('surface_entity_id', '=', scope.surfaceEntityId)
    .where('deleted_at', 'is', null)
    .$narrowType<{ surface_entity_id: string }>()
    .executeTakeFirst();
  return (
    row && {
      surfaceEntityId: row.surface_entity_id,
      kind: row.kind,
      madeInAttemptId: row.made_in_attempt_id,
      updatedAt: row.updated_at,
    }
  );
}

/**
 * The `saved[]` of a stored attempt report: every stored report was parsed
 * with its envelope before it was written, so a report that is not this
 * shape is an invariant failure and throws.
 */
export const storedSavedSchema = z.object({
  saved: z.array(attemptSavedSchema),
});

/** An attempt's stored report, for its `saved[]`. */
export async function findAttemptReport(
  executor: DatabaseExecutor,
  scope: AttemptScope & { readonly attemptId: string },
): Promise<Json | null> {
  const row = await executor
    .selectFrom('brand_attempts')
    .select('report')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', scope.attemptId)
    .executeTakeFirst();
  return row?.report ?? null;
}

/** A surface entity's id by its kind and key. */
export async function findSurfaceId(
  executor: DatabaseExecutor,
  scope: AttemptScope & { readonly kind: string; readonly key: string },
): Promise<string | undefined> {
  const row = await executor
    .selectFrom('brand_entities')
    .select('id')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('kind', '=', scope.kind as (typeof SURFACE_ENTITY_KINDS)[number])
    .where('key', '=', scope.key)
    .executeTakeFirst();
  return row?.id;
}
