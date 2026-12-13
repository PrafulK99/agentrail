import { pipelineStorage } from '../../ports/pipeline-storage.js';
import type { JourneySourceListQuery } from '@agentrail/contracts';
import { containsPattern } from '../../domain/like-pattern.js';
import type {
  DatabaseExecutor,
  JourneySourceKind,
  JourneySurface,
} from '@agentrail/db';
import { sql } from '@agentrail/db';
import {
  frameTime,
  type Fingerprint,
  type FrameBatch,
  type LinkageEvent,
} from '@agentrail/capture-schema';

import type { TimestampIdCursor } from '../../domain/keyset-cursor.js';

interface WorkspaceScope {
  readonly orgId: string;
  readonly workspaceId: string;
}

interface SourceScope extends WorkspaceScope {
  readonly sourceId: string;
}

/** One statement's rows: few enough to stay well under PostgreSQL's parameters. */
const EVENTS_PER_INSERT = 1_000;

const SOURCE_COLUMNS = [
  'id',
  'kind',
  'label',
  'secret_hint',
  'public_key',
  // node-postgres parses the arrays it knows, and an enum's is not one.
  sql<JourneySurface[]>`surfaces::text[]`.as('surfaces'),
  'created_at',
  'last_seen_at',
  'payload_capture',
] as const;

/**
 * The live source whose secret has this SHA-256, with both scope predicates
 * taken from its row: the bounded secret-resolution exception in
 * `agentrail/packages/db/AGENTS.md`. A revoked source, a deleted workspace or an
 * organization that is not active names nothing.
 */
function liveSourceBySecretSha256(
  executor: DatabaseExecutor,
  secretSha256: string,
) {
  return executor
    .selectFrom('journey_sources')
    .innerJoin('workspaces', (join) =>
      join
        .onRef('workspaces.org_id', '=', 'journey_sources.org_id')
        .onRef('workspaces.id', '=', 'journey_sources.workspace_id'),
    )
    .innerJoin('organizations', 'organizations.id', 'journey_sources.org_id')
    .select([
      'journey_sources.id as sourceId',
      'journey_sources.org_id as orgId',
      'journey_sources.workspace_id as workspaceId',
      'journey_sources.kind',
    ])
    .where('journey_sources.secret_sha256', '=', secretSha256)
    .where('journey_sources.revoked_at', 'is', null)
    .where('workspaces.deleted_at', 'is', null)
    .where('organizations.status', '=', 'active');
}

export function findLiveSourceForIngest(
  executor: DatabaseExecutor,
  secretSha256: string,
) {
  return liveSourceBySecretSha256(executor, secretSha256)
    .select([
      'journey_sources.payload_capture as payloadCapture',
      'workspaces.ingest_events_per_second as ingestEventsPerSecond',
      pipelineStorage(executor).mode('workspaces').as('pipelineMode'),
    ])
    .executeTakeFirst();
}

/** The recorder startup check reads the current key with the source. */
export function findLiveSourceBySecretSha256(
  executor: DatabaseExecutor,
  secretSha256: string,
) {
  return liveSourceBySecretSha256(executor, secretSha256)
    .select('workspaces.hash_key as hashKey')
    .executeTakeFirst();
}

export function insertIngestCall(
  executor: DatabaseExecutor,
  input: SourceScope & {
    readonly componentName: string;
    readonly componentVersion: string;
    readonly receivedAt: Date;
    readonly unknownFields: number;
  },
) {
  return executor
    .insertInto('journey_ingest_calls')
    .values({
      org_id: input.orgId,
      workspace_id: input.workspaceId,
      source_id: input.sourceId,
      component_name: input.componentName,
      component_version: input.componentVersion,
      received_at: input.receivedAt,
      accepted: 0,
      duplicates: 0,
      unknown_fields: input.unknownFields,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
}

export async function recordIngestCounts(
  executor: DatabaseExecutor,
  input: WorkspaceScope & {
    readonly callId: string;
    readonly accepted: number;
    readonly duplicates: number;
    /** What a browser call added beside its events. */
    readonly frameBatches?: number;
    readonly fingerprints?: number;
    readonly spanRecords?: number;
    readonly logRecords?: number;
    /** Payloads the call carried that object storage did not take. */
    readonly payloadsDropped?: number;
  },
): Promise<void> {
  await executor
    .updateTable('journey_ingest_calls')
    .set({
      accepted: input.accepted,
      duplicates: input.duplicates,
      frame_batches: input.frameBatches ?? 0,
      fingerprints: input.fingerprints ?? 0,
      span_records: input.spanRecords ?? 0,
      log_records: input.logRecords ?? 0,
      payloads_dropped: input.payloadsDropped ?? 0,
    })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.callId)
    .execute();
}

/**
 * Adds the events whose ids the workspace does not hold yet, and returns the
 * ids it added. The caller compares every sent event with the one stored
 * under its id, so a resend, or one id twice in a call, is never taken on
 * trust.
 */
export async function insertEvents(
  executor: DatabaseExecutor,
  input: SourceScope & {
    readonly callId: string;
    readonly events: readonly LinkageEvent[];
  },
): Promise<Set<string>> {
  // In id order, so two calls holding some of the same ids wait for each
  // other instead of deadlocking on them.
  const events = [...input.events].sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  );
  const added = new Set<string>();
  for (let at = 0; at < events.length; at += EVENTS_PER_INSERT) {
    // One transaction's connection runs one statement at a time.
    // eslint-disable-next-line no-await-in-loop
    const inserted = await executor
      .insertInto('journey_events')
      .values(
        events.slice(at, at + EVENTS_PER_INSERT).map((event) => ({
          org_id: input.orgId,
          workspace_id: input.workspaceId,
          event_id: event.id,
          source_id: input.sourceId,
          call_id: input.callId,
          surface: event.surface,
          start_ms: event.start,
          event: JSON.stringify(event),
        })),
      )
      .onConflict((conflict) =>
        conflict.columns(['org_id', 'workspace_id', 'event_id']).doNothing(),
      )
      .returning('event_id')
      .execute();
    for (const row of inserted) added.add(row.event_id);
  }
  return added;
}

/** The stored events under these ids; one array, whatever their number. */
export function findEvents(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly eventIds: readonly string[] },
) {
  return executor
    .selectFrom('journey_events')
    .select(['event_id', 'event'])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('event_id', '=', sql<string>`any(${input.eventIds}::text[])`)
    .execute();
}

/**
 * Records that a live source just sent, and what it said it captures. Under
 * the row's lock, so a revocation is either after this call or seen by it:
 * nothing returned means the source was revoked while the call was served.
 * Only forward: a call that arrived first and commits last leaves the later
 * call's time and surfaces.
 */
export function touchLiveSource(
  executor: DatabaseExecutor,
  input: SourceScope & {
    readonly surfaces: readonly JourneySurface[] | null;
    readonly seenAt: Date;
  },
) {
  return executor
    .updateTable('journey_sources')
    .set({
      last_seen_at: sql<Date>`greatest(last_seen_at, ${input.seenAt}::timestamptz)`,
      ...(input.surfaces === null
        ? {}
        : {
            surfaces: sql<
              JourneySurface[]
            >`case when last_seen_at is null or last_seen_at <= ${input.seenAt}::timestamptz then ${input.surfaces}::journey_surface[] else surfaces end`,
          }),
    })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.sourceId)
    .where('revoked_at', 'is', null)
    .returning('id')
    .executeTakeFirst();
}

export function insertSource(
  executor: DatabaseExecutor,
  input: WorkspaceScope & {
    readonly kind: JourneySourceKind;
    readonly label: string;
    /** How the secret is kept: `storedSecret` in `service.ts`. */
    readonly secretSha256: string;
    readonly secretHint: string;
    readonly publicKey: string | null;
    readonly createdBy: string;
    readonly now: Date;
  },
) {
  return executor
    .insertInto('journey_sources')
    .values({
      org_id: input.orgId,
      workspace_id: input.workspaceId,
      kind: input.kind,
      label: input.label,
      secret_sha256: input.secretSha256,
      secret_hint: input.secretHint,
      public_key: input.publicKey,
      created_by: input.createdBy,
      created_at: input.now,
      revoked_at: null,
      revoked_by: null,
      last_seen_at: null,
    })
    .returning(SOURCE_COLUMNS)
    .executeTakeFirstOrThrow();
}

/** The key every component of the workspace hashes with. */
export async function findWorkspaceHashKey(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
): Promise<string> {
  const row = await executor
    .selectFrom('workspaces')
    .select('hash_key')
    .where('org_id', '=', scope.orgId)
    .where('id', '=', scope.workspaceId)
    .executeTakeFirstOrThrow();
  return row.hash_key;
}

/**
 * Replaces the workspace's hash key with a new one, minted as every key is,
 * by the column's own default, and returns it. The old key is kept nowhere.
 */
export async function replaceWorkspaceHashKey(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
): Promise<string> {
  const row = await executor
    .updateTable('workspaces')
    .set({ hash_key: sql<string>`default` })
    .where('org_id', '=', scope.orgId)
    .where('id', '=', scope.workspaceId)
    .returning('hash_key')
    .executeTakeFirstOrThrow();
  return row.hash_key;
}

/** A workspace's live sources, oldest first, after the cursor. */
export function listLiveSourcesPage(
  executor: DatabaseExecutor,
  input: WorkspaceScope & {
    readonly cursor?: TimestampIdCursor;
    readonly limit: number;
    readonly filters: Pick<JourneySourceListQuery, 'q' | 'state' | 'kind'>;
  },
) {
  let query = executor
    .selectFrom('journey_sources')
    .select(SOURCE_COLUMNS)
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('revoked_at', 'is', null);
  const { q, state, kind } = input.filters;
  if (q !== undefined)
    query = query.where('label', 'ilike', containsPattern(q));
  if (kind !== undefined) query = query.where('kind', '=', kind);
  if (state !== undefined) {
    query = query.where(
      'last_seen_at',
      state === 'receiving' ? 'is not' : 'is',
      null,
    );
  }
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
 * Whether a live source keeps the payloads it sends now: read again inside a
 * call's transaction, since an Admin may have turned capture off after the
 * call's secret was checked. A revoked source keeps none.
 */
export async function sourceKeepsPayloads(
  executor: DatabaseExecutor,
  input: SourceScope,
): Promise<boolean> {
  const row = await executor
    .selectFrom('journey_sources')
    .select('payload_capture')
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.sourceId)
    .where('revoked_at', 'is', null)
    .executeTakeFirst();
  return row?.payload_capture === true;
}

const MANAGED_BY_ADMIN = [
  'node',
  'edge',
  'browser',
  'vercel_logs',
  'cloudflare_logs',
] as const satisfies readonly JourneySourceKind[];

/**
 * Sets whether the collector keeps a live source's payloads, and answers the
 * source as listed; nothing for a revoked or unknown source, or one the
 * platform manages (`MANAGED_BY_ADMIN`).
 */
export function setSourcePayloadCapture(
  executor: DatabaseExecutor,
  input: SourceScope & { readonly payloadCapture: boolean },
) {
  return executor
    .updateTable('journey_sources')
    .set({ payload_capture: input.payloadCapture })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.sourceId)
    .where('kind', 'in', MANAGED_BY_ADMIN)
    .where('revoked_at', 'is', null)
    .returning(SOURCE_COLUMNS)
    .executeTakeFirst();
}

/**
 * Revokes a live source an Admin may revoke; a revoked one is kept, marked
 * revoked. One the platform manages (`MANAGED_BY_ADMIN`) names nothing.
 */
export function revokeSource(
  executor: DatabaseExecutor,
  input: SourceScope & { readonly revokedBy: string; readonly now: Date },
) {
  return executor
    .updateTable('journey_sources')
    .set({ revoked_at: input.now, revoked_by: input.revokedBy })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.sourceId)
    .where('kind', 'in', MANAGED_BY_ADMIN)
    .where('revoked_at', 'is', null)
    .returning(['id', 'kind'])
    .executeTakeFirst();
}

/**
 * Adds the batches of frames whose ids the workspace does not hold yet, and
 * returns the ids it added; the caller compares each resent one with the
 * stored one, as it does events.
 */
export async function insertFrameBatches(
  executor: DatabaseExecutor,
  input: SourceScope & {
    readonly callId: string;
    readonly tab: string;
    readonly batches: readonly FrameBatch[];
  },
): Promise<Set<string>> {
  if (input.batches.length === 0) return new Set();
  const inserted = await executor
    .insertInto('journey_browser_frames')
    .values(
      input.batches.map((batch) => {
        const times = batch.frames.map(frameTime);
        return {
          org_id: input.orgId,
          workspace_id: input.workspaceId,
          batch_id: batch.id,
          source_id: input.sourceId,
          call_id: input.callId,
          tab_id: input.tab,
          page_event_id: batch.page,
          frames: JSON.stringify(batch.frames),
          frame_count: batch.frames.length,
          // A fold: a batch's thousand frames are too many to spread.
          first_ms: times.reduce((low, time) => Math.min(low, time), Infinity),
          last_ms: times.reduce(
            (high, time) => Math.max(high, time),
            -Infinity,
          ),
        };
      }),
    )
    .onConflict((conflict) =>
      conflict.columns(['org_id', 'workspace_id', 'batch_id']).doNothing(),
    )
    .returning('batch_id')
    .execute();
  return new Set(inserted.map((row) => row.batch_id));
}

/** The stored batches under these ids, as they were sent. */
export function findFrameBatches(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly batchIds: readonly string[] },
) {
  return executor
    .selectFrom('journey_browser_frames')
    .select(['batch_id', 'tab_id', 'page_event_id', 'frames'])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('batch_id', '=', sql<string>`any(${input.batchIds}::text[])`)
    .execute();
}

/** Adds the fingerprints whose ids the workspace does not hold yet, and returns how many. */
export async function insertFingerprints(
  executor: DatabaseExecutor,
  input: SourceScope & {
    readonly callId: string;
    readonly tab: string;
    readonly fingerprints: readonly Fingerprint[];
  },
): Promise<Set<string>> {
  if (input.fingerprints.length === 0) return new Set();
  const inserted = await executor
    .insertInto('journey_browser_fingerprints')
    .values(
      input.fingerprints.map((fingerprint) => ({
        org_id: input.orgId,
        workspace_id: input.workspaceId,
        fingerprint_id: fingerprint.id,
        source_id: input.sourceId,
        call_id: input.callId,
        tab_id: input.tab,
        page_event_id: fingerprint.page,
        components: JSON.stringify(fingerprint.components),
      })),
    )
    .onConflict((conflict) =>
      conflict
        .columns(['org_id', 'workspace_id', 'fingerprint_id'])
        .doNothing(),
    )
    .returning('fingerprint_id')
    .execute();
  return new Set(inserted.map((row) => row.fingerprint_id));
}

/** The stored fingerprints under these ids, as they were sent. */
export function findFingerprints(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly fingerprintIds: readonly string[] },
) {
  return executor
    .selectFrom('journey_browser_fingerprints')
    .select(['fingerprint_id', 'tab_id', 'page_event_id', 'components'])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where(
      'fingerprint_id',
      '=',
      sql<string>`any(${input.fingerprintIds}::text[])`,
    )
    .execute();
}
