import type { JourneyMemberState, JsonValue } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import {
  diffReopenedJourneys,
  journeySnapshotsOf,
  type ExistingJourneySnapshot,
  type JourneyKeyRow,
  type JourneyMemberRow,
  type JourneyWrites,
  type NextJourney,
  type NextJourneys,
  type StoredJourney,
} from '../../src/modules/journey-linking/diff.js';

/**
 * Which reopened journeys a run's write replaces: only those it computed
 * differently from what is stored, in any column, key or member, so the
 * write leaves the tables exactly as deleting and inserting them all would.
 */

const TENANT = {
  org_id: '019a0000-0000-7000-8000-0000000000a1',
  workspace_id: '019a0000-0000-7000-8000-0000000000b1',
} as const;
const RECEIVED = Date.parse('2026-11-27T12:00:00.000Z');

type Row = NextJourney;
type Key = JourneyKeyRow & typeof TENANT;
type Member = JourneyMemberRow & typeof TENANT;
type Next = NextJourneys<Row, Key, Member>;

interface Planned {
  readonly id: string;
  readonly members: readonly (readonly [string, JourneyMemberState])[];
  readonly keys?: readonly string[];
}

/** A journey's rows as a run computes them, each column with a value of its own. */
function computed(journeys: readonly Planned[]): Next {
  return {
    journeyRows: journeys.map(({ id, members }) => {
      const count = (state: JourneyMemberState) =>
        members.filter(([, held]) => held === state).length;
      const [anchor] = members;
      if (anchor === undefined) throw new Error('a journey holds an event');
      return {
        ...TENANT,
        id,
        anchor_event_id: anchor[0],
        anchor_basis: 'earliest',
        entry_event_id: anchor[0],
        actor_kind: 'agent',
        actor_name: 'Claude',
        actor_basis: 'declared',
        actor_signed_in: false,
        actor_harness: 'Claude Code',
        actor_model: null,
        events: members.length,
        proven: count('proven'),
        inferred: count('inferred'),
        ambiguous: count('ambiguous'),
        start_ms: 1_000.25,
        end_ms: 2_000.5,
        last_received_at: new Date(RECEIVED),
        first_received_at: new Date(RECEIVED - 60_000),
        surfaces: ['edge', 'http'],
        diagnostic_only: false,
        detail: JSON.stringify({
          journey: {
            id,
            anchor: { eventId: anchor[0], basis: 'earliest' },
            events: members.map(([eventId, state]) => ({
              eventId,
              state,
              p: 0.97,
              via: null,
            })),
          },
          links: [{ from: anchor[0], to: anchor[0], p: 0.93, kind: 'proof' }],
          ambiguities: [],
          clockOffsets: [{ instance: 'www-1', offsetMs: 12.5 }],
          drivers: [],
          behaviour: { model: null, builder: { name: 'Anthropic' } },
          identity: { actor: { kind: 'agent', name: 'Claude' } },
        }),
      };
    }),
    keyRows: journeys.flatMap(({ id, keys = [] }) =>
      keys.map((key) => ({ ...TENANT, journey_id: id, key_sha256: key })),
    ),
    memberRows: journeys.flatMap(({ id, members }) =>
      members.map(([event_id, state]) => ({
        ...TENANT,
        event_id,
        journey_id: id,
        state,
      })),
    ),
  };
}

/** JSONB's own key order, shorter keys first, which no JS object is built in. */
function asJsonb(value: unknown): JsonValue {
  if (Array.isArray(value)) return value.map(asJsonb);
  if (value === null || typeof value !== 'object') return value as JsonValue;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, field]) => [key, asJsonb(field)]),
  );
}

/**
 * The journeys as PostgreSQL hands them back once stored: `detail` parsed
 * from JSONB, every date and array a new object, the keys and members in
 * their own order.
 */
function asStored(next: Next): Map<string, ExistingJourneySnapshot> {
  const rows = next.journeyRows.map(
    (row) =>
      ({
        ...row,
        version: '1',
        last_received_at: new Date(row.last_received_at.getTime()),
        first_received_at:
          row.first_received_at === null
            ? null
            : new Date(row.first_received_at.getTime()),
        surfaces: [...row.surfaces],
        detail: asJsonb(JSON.parse(row.detail)),
      }) satisfies StoredJourney & { version: string },
  );
  return journeySnapshotsOf(
    rows,
    next.keyRows.toReversed(),
    next.memberRows.toReversed(),
  );
}

/** The tables of one workspace, as their primary keys hold them. */
interface Tables {
  readonly journeys: Map<string, Row>;
  readonly keys: Map<string, Key>;
  readonly members: Map<string, Member>;
}

function tablesOf(next: Next): Tables {
  return insert(
    { journeys: new Map(), keys: new Map(), members: new Map() },
    next.journeyRows,
    next.keyRows,
    next.memberRows,
  );
}

/** Deletes journeys with their keys and members, as their foreign keys cascade. */
function remove(tables: Tables, journeyIds: readonly string[]): Tables {
  const going = new Set(journeyIds);
  const kept = <T extends { readonly journey_id: string }>(
    rows: Map<string, T>,
  ) => new Map([...rows].filter(([, row]) => !going.has(row.journey_id)));
  return {
    journeys: new Map([...tables.journeys].filter(([id]) => !going.has(id))),
    keys: kept(tables.keys),
    members: kept(tables.members),
  };
}

/** Inserts rows, refusing one whose primary key is held, as PostgreSQL does. */
function insert(
  tables: Tables,
  journeys: readonly Row[],
  keys: readonly Key[],
  members: readonly Member[],
): Tables {
  const into = <T>(
    rows: Map<string, T>,
    added: readonly T[],
    pk: (row: T) => string,
  ) => {
    const out = new Map(rows);
    for (const row of added) {
      if (out.has(pk(row))) throw new Error(`duplicate key ${pk(row)}`);
      out.set(pk(row), row);
    }
    return out;
  };
  return {
    journeys: into(tables.journeys, journeys, (row) => row.id),
    keys: into(
      tables.keys,
      keys,
      (row) => `${row.key_sha256}:${row.journey_id}`,
    ),
    members: into(tables.members, members, (row) => row.event_id),
  };
}

function write(tables: Tables, writes: JourneyWrites<Row, Key, Member>) {
  return insert(
    remove(tables, writes.deleteJourneyIds),
    writes.insertJourneyRows,
    writes.insertKeyRows,
    writes.insertMemberRows,
  );
}

const ONE: Planned = {
  id: 'journey:e1',
  members: [
    ['e1', 'proven'],
    ['e2', 'proven'],
  ],
  keys: ['a'.repeat(64), 'b'.repeat(64)],
};

describe('which reopened journeys a run rewrites', () => {
  // Fails if someone compares `detail` as text against what PostgreSQL hands
  // back (`JSON.stringify(stored.detail) === next.detail`): JSONB reorders an
  // object's keys, so every journey would read as changed and be rewritten.
  it('leaves a journey computed exactly as stored, whatever order JSONB keeps its detail in', () => {
    const next = computed([ONE]);
    const writes = diffReopenedJourneys({
      reopenedJourneyIds: ['journey:e1'],
      previous: asStored(next),
      next,
    });

    expect(writes).toEqual({
      unchangedJourneyIds: ['journey:e1'],
      deleteJourneyIds: [],
      insertJourneyRows: [],
      insertKeyRows: [],
      insertMemberRows: [],
    });
  });

  const detailed =
    (change: (detail: Record<string, unknown>) => void) => (next: Next) => ({
      ...next,
      journeyRows: next.journeyRows.map((row) => {
        const detail = JSON.parse(row.detail) as Record<string, unknown>;
        change(detail);
        return { ...row, detail: JSON.stringify(detail) };
      }),
    });
  const column =
    <C extends keyof Row>(name: C, value: Row[C]) =>
    (next: Next) => ({
      ...next,
      journeyRows: next.journeyRows.map((row) => ({ ...row, [name]: value })),
    });

  // Fails if someone drops any one comparison: a key, a member or its state,
  // or a column (each compared by value, a date by its time) the run computes
  // anew, so a journey whose stored copy is out of date is left as it was.
  it.each<{
    readonly axis: string;
    readonly next?: (next: Next) => Next;
    readonly stored?: (
      stored: ExistingJourneySnapshot,
    ) => ExistingJourneySnapshot;
  }>([
    {
      axis: 'a member added',
      next: (next) => ({
        ...next,
        memberRows: [
          ...next.memberRows,
          {
            ...TENANT,
            event_id: 'e3',
            journey_id: 'journey:e1',
            state: 'proven',
          },
        ],
      }),
    },
    {
      axis: 'a member gone',
      next: (next) => ({ ...next, memberRows: next.memberRows.slice(1) }),
    },
    ...(['inferred', 'ambiguous'] as const).map((state) => ({
      axis: `a member now ${state}`,
      next: (next: Next) => ({
        ...next,
        memberRows: next.memberRows.map((row) =>
          row.event_id === 'e2' ? { ...row, state } : row,
        ),
      }),
    })),
    {
      axis: 'a key added',
      next: (next) => ({
        ...next,
        keyRows: [
          ...next.keyRows,
          { ...TENANT, journey_id: 'journey:e1', key_sha256: 'c'.repeat(64) },
        ],
      }),
    },
    {
      axis: 'a key the store lost',
      stored: (stored) => ({
        ...stored,
        keySha256s: stored.keySha256s.slice(1),
      }),
    },
    {
      axis: 'a key replaced by another',
      next: (next) => ({
        ...next,
        keyRows: next.keyRows.map((row, index) =>
          index === 0 ? { ...row, key_sha256: 'c'.repeat(64) } : row,
        ),
      }),
    },
    { axis: 'actor_kind', next: column('actor_kind', 'crawler') },
    { axis: 'actor_name', next: column('actor_name', 'ChatGPT') },
    { axis: 'actor_basis', next: column('actor_basis', 'verified') },
    { axis: 'actor_signed_in', next: column('actor_signed_in', true) },
    { axis: 'actor_harness', next: column('actor_harness', 'Cursor') },
    { axis: 'actor_model', next: column('actor_model', 'claude-opus-5-5') },
    { axis: 'diagnostic_only', next: column('diagnostic_only', true) },
    { axis: 'anchor_basis', next: column('anchor_basis', 'principal') },
    { axis: 'entry_event_id', next: column('entry_event_id', 'e2') },
    { axis: 'start_ms', next: column('start_ms', 1_000.5) },
    { axis: 'end_ms', next: column('end_ms', 2_500) },
    { axis: 'surfaces', next: column('surfaces', ['edge']) },
    {
      axis: 'last_received_at',
      next: column('last_received_at', new Date(RECEIVED + 1)),
    },
    {
      // In the ClickHouse modes a member whose event ClickHouse lacks is not
      // read, so the run computes the journey without it.
      axis: 'event count, past the members read',
      stored: (stored) => ({
        ...stored,
        row: { ...stored.row, events: stored.row.events + 1 },
      }),
    },
    {
      axis: 'first_received_at, stored before raw facts were',
      stored: (stored) => ({
        ...stored,
        row: { ...stored.row, first_received_at: null },
      }),
    },
    {
      axis: 'detail.clockOffsets',
      next: detailed((detail) => {
        detail.clockOffsets = [{ instance: 'www-1', offsetMs: 13 }];
      }),
    },
    {
      axis: 'detail.links',
      next: detailed((detail) => {
        detail.links = [];
      }),
    },
    {
      axis: 'detail.drivers',
      next: detailed((detail) => {
        detail.drivers = [{ eventId: 'e1', kind: 'agent', rule: 'keys', p: 1 }];
      }),
    },
    {
      axis: 'detail.identity',
      next: detailed((detail) => {
        detail.identity = { actor: { kind: 'agent', name: 'Codex' } };
      }),
    },
  ])('rewrites a journey whose $axis', ({ next: change, stored: was }) => {
    const before = computed([ONE]);
    const next = change?.(before) ?? before;
    const previous = new Map(
      [...asStored(before)].map(([id, snapshot]) => [
        id,
        was?.(snapshot) ?? snapshot,
      ]),
    );
    const writes = diffReopenedJourneys({
      reopenedJourneyIds: ['journey:e1'],
      previous,
      next,
    });

    expect(writes.unchangedJourneyIds).toEqual([]);
    expect(writes.deleteJourneyIds).toEqual(['journey:e1']);
    expect(writes.insertJourneyRows).toEqual(next.journeyRows);
    expect(writes.insertKeyRows).toEqual(next.keyRows);
    expect(writes.insertMemberRows).toEqual(next.memberRows);
  });

  // Fails if someone keeps a changed journey that keeps its id out of the
  // delete (an event moving between two would meet its old member row, and
  // the journey its old row), or inserts an unchanged journey's rows again.
  it('leaves the tables as replacing every reopened journey would, through a move, a merge and a split', () => {
    const stored = computed([
      // An event moves from one journey to the next.
      {
        id: 'journey:e1',
        members: [
          ['e1', 'proven'],
          ['e2', 'inferred'],
        ],
        keys: ['a'.repeat(64)],
      },
      { id: 'journey:e3', members: [['e3', 'proven']], keys: ['b'.repeat(64)] },
      // Two merge into the first.
      { id: 'journey:e5', members: [['e5', 'proven']] },
      { id: 'journey:e6', members: [['e6', 'proven']] },
      // One splits under a new id.
      {
        id: 'journey:e7',
        members: [
          ['e7', 'proven'],
          ['e8', 'proven'],
        ],
      },
      // One the run reopened and left as it was.
      { id: 'journey:e9', members: [['e9', 'proven']], keys: ['c'.repeat(64)] },
    ]);
    const next = computed([
      { id: 'journey:e1', members: [['e1', 'proven']], keys: ['a'.repeat(64)] },
      {
        id: 'journey:e3',
        members: [
          ['e2', 'inferred'],
          ['e3', 'proven'],
        ],
        keys: ['a'.repeat(64), 'b'.repeat(64)],
      },
      {
        id: 'journey:e5',
        members: [
          ['e5', 'proven'],
          ['e6', 'inferred'],
        ],
      },
      { id: 'journey:e7', members: [['e7', 'proven']] },
      { id: 'journey:e8', members: [['e8', 'proven']] },
      { id: 'journey:e9', members: [['e9', 'proven']], keys: ['c'.repeat(64)] },
      // A journey of new events alone.
      { id: 'journey:e10', members: [['e10', 'proven']] },
    ]);
    const reopenedJourneyIds = stored.journeyRows.map((row) => row.id);
    const writes = diffReopenedJourneys({
      reopenedJourneyIds,
      previous: asStored(stored),
      next,
    });

    expect(writes.unchangedJourneyIds).toEqual(['journey:e9']);
    expect(writes.deleteJourneyIds).toEqual([
      'journey:e1',
      'journey:e3',
      'journey:e5',
      'journey:e6',
      'journey:e7',
    ]);
    const replacedWhole = write(tablesOf(stored), {
      unchangedJourneyIds: [],
      deleteJourneyIds: reopenedJourneyIds,
      insertJourneyRows: next.journeyRows,
      insertKeyRows: next.keyRows,
      insertMemberRows: next.memberRows,
    });
    expect(write(tablesOf(stored), writes)).toEqual(replacedWhole);
  });
});
