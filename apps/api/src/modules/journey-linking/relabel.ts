import { databaseHooks } from '../../ports/database-hooks.js';
import { isDeepStrictEqual } from 'node:util';

import type { DatabaseRuntime, JourneyActorKind } from '@agentrail/db';
import {
  linkageEventSchema,
  type LinkageEvent,
} from '@agentrail/capture-schema';

import type { LinkingEngine } from '../../ports/linking-engine.js';
import { memberFrom } from '../../ports/raw-event-store.js';
import {
  rawStoreForWorkspace,
  type ClickHouseSettledJourneysReader,
  type ClickHouseSettledJourneysWriter,
  type RawStoreReader,
} from '../../adapters/raw-store/index.js';
import { storedBehaviourOf, storedIdentityOf } from './behaviour.js';
import { listHarnessOf } from './identity.js';
import {
  InconsistentLinkageError,
  linkedJourneyDetailSchema,
} from './output.js';
import {
  findJourneyStepCounts,
  findJourneysById,
  updateJourneyLabelsReturningIds,
  type RelabelledRow,
} from './relabel-repository.js';
import { lockRunWrites } from './repository.js';
import { EVENTS_PER_RUN, type WorkspaceScope } from './service.js';
import { summaryOf } from './summary.js';

/**
 * Who each stored journey is, worked out again from its stored steps by the
 * rules this API runs, and written where it changed.
 * A journey keeps the label it was linked with until a run
 * relinks it, so a change of rules reaches old rows only this way. It writes
 * a row's actor columns and its detail's `behaviour` and `identity`, never
 * its steps, members, links or id, under the workspace's run lock, and only
 * where the run that wrote the row is still the one that did: a journey a run
 * relinked since is that run's. So it can run again, and a second run changes
 * nothing.
 */

/* Sequential throughout: an operator's command, one page and one workspace
   after another, so it never holds more than one page or races its own writes. */
/* eslint-disable no-await-in-loop */

/** Journeys whose ids and step counts one read lists. */
const PAGE = 200;

/** The labels a relabel can change, for its count of each. */
export const RELABELLED = [
  'kind',
  'name',
  'basis',
  'signedIn',
  'harness',
  'model',
  'detail',
] as const;
type Relabelled = (typeof RELABELLED)[number];

export interface WorkspaceRelabel {
  readonly journeys: number;
  /** Journeys whose labels the current rules change. */
  readonly changed: number;
  /** Of those, how many were written; none on a dry run. */
  readonly written: number;
  /** Changed, and relinked by a run before they could be written. */
  readonly relinked: number;
  readonly byLabel: Readonly<Record<Relabelled, number>>;
}

export type RelabelCursor =
  | { readonly phase: 'pg'; readonly after: string | null }
  | { readonly phase: 'settled'; readonly after: string | null };

export interface RelabelChunkResult extends WorkspaceRelabel {
  /** Next cursor to resume from, or `null` once both PostgreSQL and settled phases are done. */
  readonly nextCursor: RelabelCursor | null;
}

export interface RelabelSourceRow {
  readonly id: string;
  readonly run_id: string;
  readonly detail: unknown;
  readonly first_received_at: Date | null;
  readonly actor_kind: JourneyActorKind;
  readonly actor_name: string | null;
  readonly actor_basis: 'verified' | 'declared' | 'observed' | null;
  readonly actor_signed_in: boolean;
  readonly actor_harness: string | null;
  readonly actor_model: string | null;
  readonly operator?: string | null;
}

export interface RelabelSettledStore {
  readonly reader: Pick<
    ClickHouseSettledJourneysReader,
    'findSettledJourneyStepCountsPage' | 'findSettledJourneysByIds'
  >;
  readonly writer: Pick<
    ClickHouseSettledJourneysWriter,
    'insertSettledJourneys'
  >;
}

export interface ComputedRelabel extends RelabelledRow {
  readonly operator: string | null;
}

/** What a relabel reads behaviour with: the engine that linked the workspace's journeys. */
export type RelabelEngine = Pick<
  LinkingEngine,
  'behaviourOf' | 'observedModel'
>;

/** The row's labels by the current rules, and which of them changed; null where none did. */
export function relabelled(
  row: RelabelSourceRow,
  eventById: ReadonlyMap<string, LinkageEvent>,
  engine: RelabelEngine,
): { readonly row: ComputedRelabel; readonly changes: Relabelled[] } | null {
  const detail = linkedJourneyDetailSchema.parse(row.detail);
  const read = engine.behaviourOf({
    journey: detail.journey,
    links: detail.links,
    events: detail.journey.events.flatMap(({ eventId }) => {
      const event = eventById.get(eventId);
      return event === undefined ? [] : [event];
    }),
    clockOffsets: detail.clockOffsets,
  });
  const summary = summaryOf(detail, eventById, read, engine);
  const { actor } = summary.identity;
  const behaviour = storedBehaviourOf(summary.read, actor, summary.proven);
  const identity = storedIdentityOf(summary.identity);
  const operator = identity.operator?.name ?? null;
  const next: ComputedRelabel = {
    id: row.id,
    runId: row.run_id,
    actorKind: actor.kind,
    actorName: actor.name,
    actorBasis: actor.basis,
    actorSignedIn: actor.signedIn,
    actorHarness: listHarnessOf(summary.identity),
    actorModel: summary.identity.model?.name ?? null,
    operator,
    // The stored detail as it is, but for the two keys these rules write.
    detail: JSON.stringify({
      ...(row.detail as Record<string, unknown>),
      behaviour,
      identity,
    }),
  };
  const changes = (
    [
      ['kind', row.actor_kind === next.actorKind],
      ['name', row.actor_name === next.actorName],
      ['basis', row.actor_basis === next.actorBasis],
      ['signedIn', row.actor_signed_in === next.actorSignedIn],
      ['harness', row.actor_harness === next.actorHarness],
      ['model', row.actor_model === next.actorModel],
      [
        'detail',
        isDeepStrictEqual(detail.behaviour, behaviour) &&
          isDeepStrictEqual(detail.identity, identity) &&
          (row.operator === undefined || row.operator === next.operator),
      ],
    ] as const
  ).flatMap(([label, same]) => (same ? [] : [label]));
  return changes.length === 0 ? null : { row: next, changes };
}

/** The events these journeys hold, as their run linked them. */
export async function eventsOf(
  db: DatabaseRuntime['db'],
  scope: WorkspaceScope,
  rows: readonly RelabelSourceRow[],
  reader: RawStoreReader | undefined,
): Promise<Map<string, LinkageEvent>> {
  const byId = new Map<string, LinkageEvent>();
  const missing: string[] = [];
  for (const row of rows) {
    const detail = linkedJourneyDetailSchema.parse(row.detail);
    // A journey of a backend's telemetry was linked from its projection,
    // which its detail keeps; any other from its stored events.
    if (detail.telemetry !== undefined)
      for (const event of detail.telemetry.events) byId.set(event.id, event);
    else missing.push(...detail.journey.events.map(({ eventId }) => eventId));
  }
  if (missing.length > 0) {
    const raw = await rawStoreForWorkspace(db, scope, reader);
    for (const { event_id, event } of await raw.eventsByIds(
      scope,
      [...new Set(missing)],
      memberFrom(rows),
    ))
      if (!byId.has(event_id))
        byId.set(event_id, linkageEventSchema.parse(event));
  }
  for (const row of rows)
    for (const { eventId } of linkedJourneyDetailSchema.parse(row.detail)
      .journey.events)
      if (!byId.has(eventId))
        throw new InconsistentLinkageError(
          `A stored journey holds an event that is not stored: ${eventId}.`,
        );
  return byId;
}

/**
 * A page's journeys in groups whose stored steps together stay within what a
 * linking run reads (`EVENTS_PER_RUN`), so the relabel never holds more of
 * them, their details or its writes at once than the linker does; a journey
 * past it is read on its own.
 */
export function byEventBudget<Row>(
  rows: readonly Row[],
  stepsOf: (row: Row) => number,
  budget: number,
): Row[][] {
  const groups: Row[][] = [];
  let group: Row[] = [];
  let held = 0;
  for (const row of rows) {
    const steps = stepsOf(row);
    if (group.length > 0 && held + steps > budget) {
      groups.push(group);
      group = [];
      held = 0;
    }
    group.push(row);
    held += steps;
  }
  if (group.length > 0) groups.push(group);
  return groups;
}

/** One workspace's journeys, a page at a time; written unless asked only to say. */
export async function relabelWorkspace(
  db: DatabaseRuntime['db'],
  scope: WorkspaceScope,
  options: {
    readonly dryRun: boolean;
    readonly engine: RelabelEngine;
    readonly rawReader?: RawStoreReader | undefined;
    readonly settled?: RelabelSettledStore | undefined;
  },
): Promise<WorkspaceRelabel> {
  const storage = databaseHooks(db);
  if (storage) return storage.relabelWorkspace(db, scope, options);
  return relabelPostgres(db, scope, options);
}

/**
 * Processes a bounded number of pages of one workspace's relabel starting from
 * `cursor`, returning a serializable `nextCursor` so durable Inngest steps can
 * resume across step limits without holding state in memory.
 */
export async function relabelWorkspaceChunk(
  db: DatabaseRuntime['db'],
  scope: WorkspaceScope,
  options: {
    readonly dryRun: boolean;
    readonly engine: RelabelEngine;
    readonly cursor: RelabelCursor;
    readonly maxPages: number;
    readonly rawReader?: RawStoreReader | undefined;
    readonly settled?: RelabelSettledStore | undefined;
  },
): Promise<RelabelChunkResult> {
  const storage = databaseHooks(db);
  if (storage) return storage.relabelWorkspaceChunk(db, scope, options);
  return relabelPostgres(db, scope, options);
}

async function relabelPostgres(
  db: DatabaseRuntime['db'],
  scope: WorkspaceScope,
  options: Parameters<typeof relabelWorkspace>[2] & {
    cursor?: RelabelCursor;
    maxPages?: number;
  },
): Promise<RelabelChunkResult> {
  const byLabel = Object.fromEntries(
    RELABELLED.map((label) => [label, 0]),
  ) as Record<Relabelled, number>;
  let journeys = 0,
    changed = 0,
    written = 0;
  let after = options.cursor?.after ?? null;
  let nextCursor: RelabelCursor | null = null;
  for (
    let pageIndex = 0;
    options.cursor?.phase !== 'settled' &&
    (options.maxPages === undefined || pageIndex < options.maxPages);
    pageIndex += 1
  ) {
    const page = await findJourneyStepCounts(db, {
      ...scope,
      after,
      limit: PAGE,
    });
    if (page.length === 0) {
      nextCursor = null;
      break;
    }
    for (const group of byEventBudget(
      page,
      ({ steps }) => steps,
      EVENTS_PER_RUN,
    )) {
      const rows = await findJourneysById(db, {
        ...scope,
        ids: group.map(({ id }) => id),
      });
      // Worked out before the transaction, which holds the workspace's runs.
      const eventById = await eventsOf(db, scope, rows, options.rawReader);
      const writes: ComputedRelabel[] = [];
      for (const row of rows) {
        const result = relabelled(row, eventById, options.engine);
        if (result === null) continue;
        writes.push(result.row);
        for (const label of result.changes) byLabel[label] += 1;
      }
      journeys += rows.length;
      changed += writes.length;
      if (options.dryRun || writes.length === 0) continue;
      const updatedIds = await db.transaction().execute(async (tx) => {
        await lockRunWrites(tx, scope);
        return updateJourneyLabelsReturningIds(tx, scope, writes);
      });
      written += updatedIds.length;
    }
    after = page.at(-1)?.id ?? null;
    nextCursor = page.length < PAGE ? null : { phase: 'pg', after };
    if (nextCursor === null) break;
  }
  return {
    journeys,
    changed,
    written,
    byLabel,
    relinked: options.dryRun ? 0 : changed - written,
    nextCursor,
  };
}
