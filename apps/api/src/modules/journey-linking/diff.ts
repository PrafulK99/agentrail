import { isDeepStrictEqual } from 'node:util';

import type { DB, JourneyMemberState, Selectable } from '@agentrail/db';

/**
 * Which journeys a run's write must replace. A run links the journeys it
 * reopened from scratch, and most come out exactly as they were stored
 * (74% to 99% of a run's on prod, November 2026). Deleting and inserting
 * those again rewrote every one of their keys, members and alert outcomes
 * for nothing, under the run lock. A journey whose row, keys and members
 * are all what the run computed is left as stored, its run's id included;
 * every other reopened journey is deleted, and every journey the run
 * computed that is not left is inserted, as before.
 */

type StoredJourneyRow = Selectable<DB['linked_journeys']>;

/** The columns a run computes: all but the tenant, the id and the run that wrote it. */
type ComputedColumn = Exclude<
  keyof StoredJourneyRow,
  'org_id' | 'workspace_id' | 'id' | 'run_id'
>;

/**
 * The columns listed, if they are every computed column: one added to
 * `linked_journeys` fails to compile here, naming itself, until the diff
 * compares it, so no journey can be left with a stale value of it.
 */
function everyColumn<const Listed extends readonly ComputedColumn[]>(
  columns: Listed &
    ([Exclude<ComputedColumn, Listed[number]>] extends [never]
      ? unknown
      : { readonly uncompared: Exclude<ComputedColumn, Listed[number]> }),
): Listed {
  return columns;
}

/** Every computed column, in the order compared: `detail`, the costliest, last. */
const JOURNEY_COLUMNS = everyColumn([
  'anchor_event_id',
  'anchor_basis',
  'entry_event_id',
  'actor_kind',
  'actor_name',
  'actor_basis',
  'actor_signed_in',
  'actor_harness',
  'actor_model',
  'events',
  'proven',
  'inferred',
  'ambiguous',
  'start_ms',
  'end_ms',
  'last_received_at',
  'first_received_at',
  'surfaces',
  'diagnostic_only',
  'detail',
]);

/** A stored journey's row as read, but the run's id. */
export type StoredJourney = Pick<StoredJourneyRow, ComputedColumn | 'id'>;

/** A journey's row as a run is about to write it, but the run's id: `detail` is the JSON text sent. */
export type NextJourney = {
  readonly org_id: string;
  readonly workspace_id: string;
  readonly id: string;
  readonly detail: string;
} & {
  readonly [
    Column in Exclude<ComputedColumn, 'detail'>
  ]: StoredJourneyRow[Column];
};

export interface JourneyKeyRow {
  readonly journey_id: string;
  readonly key_sha256: string;
}

export interface JourneyMemberRow {
  readonly journey_id: string;
  readonly event_id: string;
  readonly state: JourneyMemberState;
}

interface Member {
  readonly eventId: string;
  readonly state: JourneyMemberState;
}

/** A reopened journey as stored when the run read it. */
export interface ExistingJourneySnapshot {
  readonly row: StoredJourney;
  /**
   * The row's version (`xmin`) when read. An operator's relabel or read
   * removal changes rows without storing a run, so the write checks it
   * again under the run lock before it leaves the journey as stored.
   */
  readonly version: string;
  /** Its keys' hashes, sorted. */
  readonly keySha256s: readonly string[];
  /** Its members, sorted by event id. */
  readonly members: readonly Member[];
}

/** Each journey's computed rows, as one run's write would store them. */
export interface NextJourneys<
  Row extends NextJourney,
  Key extends JourneyKeyRow,
  MemberRow extends JourneyMemberRow,
> {
  readonly journeyRows: readonly Row[];
  readonly keyRows: readonly Key[];
  readonly memberRows: readonly MemberRow[];
}

/** What a run's write deletes and inserts, and the reopened journeys it leaves as stored. */
export interface JourneyWrites<
  Row extends NextJourney,
  Key extends JourneyKeyRow,
  MemberRow extends JourneyMemberRow,
> {
  /** Reopened journeys the run computed exactly as stored: neither deleted nor inserted. */
  readonly unchangedJourneyIds: readonly string[];
  /** Every other reopened journey, deleted with its keys, members and alert outcomes. */
  readonly deleteJourneyIds: readonly string[];
  readonly insertJourneyRows: readonly Row[];
  readonly insertKeyRows: readonly Key[];
  readonly insertMemberRows: readonly MemberRow[];
}

/** Code unit order: one order for what was stored and what was computed. */
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The rows of each journey, in the order given. */
function byJourney<Row extends { readonly journey_id: string }>(
  rows: readonly Row[],
): Map<string, Row[]> {
  const grouped = new Map<string, Row[]>();
  for (const row of rows) {
    const held = grouped.get(row.journey_id);
    if (held === undefined) grouped.set(row.journey_id, [row]);
    else held.push(row);
  }
  return grouped;
}

const keysOf = (rows: readonly JourneyKeyRow[] | undefined) =>
  (rows ?? []).map((row) => row.key_sha256).sort(byText);

const membersOf = (rows: readonly JourneyMemberRow[] | undefined): Member[] =>
  (rows ?? [])
    .map((row) => ({ eventId: row.event_id, state: row.state }))
    .sort((a, b) => byText(a.eventId, b.eventId));

/**
 * Each reopened journey as stored: its row and version, and its keys and
 * members. The members are those the run read beside the events it linked,
 * not read again.
 */
export function journeySnapshotsOf(
  rows: readonly (StoredJourney & { readonly version: string })[],
  keys: readonly JourneyKeyRow[],
  members: readonly JourneyMemberRow[],
): Map<string, ExistingJourneySnapshot> {
  const keysByJourney = byJourney(keys);
  const membersByJourney = byJourney(members);
  return new Map(
    rows.map(({ version, ...row }) => [
      row.id,
      {
        row,
        version,
        keySha256s: keysOf(keysByJourney.get(row.id)),
        members: membersOf(membersByJourney.get(row.id)),
      },
    ]),
  );
}

/**
 * Whether a stored column holds what the run would write. Dates compare by
 * time and arrays in order (`surfaces` come in one fixed order). `detail`
 * compares as the JSON the run sends, parsed, against the JSONB PostgreSQL
 * hands back, whose keys it reorders, by value, so key order alone never
 * reads as a change.
 */
function sameColumn(
  column: ComputedColumn,
  stored: StoredJourney,
  next: NextJourney,
): boolean {
  if (column === 'detail')
    return isDeepStrictEqual(stored.detail, JSON.parse(next.detail));
  return isDeepStrictEqual(stored[column], next[column]);
}

/**
 * The reopened journeys the run computed exactly as stored: every column but
 * the run's id, every key and every member with its state. A member the run
 * did not read (in the ClickHouse modes, one whose event ClickHouse lacks)
 * is in no journey it computes, so the journey's event count differs from
 * its row's and the journey is replaced, as a full write would replace it.
 */
export function unchangedJourneysOf<
  Row extends NextJourney,
  Key extends JourneyKeyRow,
  MemberRow extends JourneyMemberRow,
>(
  previous: ReadonlyMap<string, ExistingJourneySnapshot>,
  next: NextJourneys<Row, Key, MemberRow>,
): Set<string> {
  const keysByJourney = byJourney(next.keyRows);
  const membersByJourney = byJourney(next.memberRows);
  const unchanged = new Set<string>();
  for (const row of next.journeyRows) {
    const stored = previous.get(row.id);
    if (
      stored !== undefined &&
      isDeepStrictEqual(stored.keySha256s, keysOf(keysByJourney.get(row.id))) &&
      isDeepStrictEqual(
        stored.members,
        membersOf(membersByJourney.get(row.id)),
      ) &&
      JOURNEY_COLUMNS.every((column) => sameColumn(column, stored.row, row))
    )
      unchanged.add(row.id);
  }
  return unchanged;
}

/**
 * The write that leaves these reopened journeys as stored: it deletes every
 * other reopened journey, and inserts every computed journey but these with
 * its keys and members. Each deleted journey goes before any insert, so an
 * event moving between two changed journeys never meets its old member row.
 */
export function journeyWritesOf<
  Row extends NextJourney,
  Key extends JourneyKeyRow,
  MemberRow extends JourneyMemberRow,
>(
  reopenedJourneyIds: readonly string[],
  unchanged: ReadonlySet<string>,
  next: NextJourneys<Row, Key, MemberRow>,
): JourneyWrites<Row, Key, MemberRow> {
  return {
    unchangedJourneyIds: reopenedJourneyIds.filter((id) => unchanged.has(id)),
    deleteJourneyIds: reopenedJourneyIds.filter((id) => !unchanged.has(id)),
    insertJourneyRows: next.journeyRows.filter((row) => !unchanged.has(row.id)),
    insertKeyRows: next.keyRows.filter((row) => !unchanged.has(row.journey_id)),
    insertMemberRows: next.memberRows.filter(
      (row) => !unchanged.has(row.journey_id),
    ),
  };
}

/**
 * The write once some journeys it would leave turned out stale, changed
 * since they were read: those are replaced too, as a full write would.
 */
export function replacingStale<
  Row extends NextJourney,
  Key extends JourneyKeyRow,
  MemberRow extends JourneyMemberRow,
>(
  writes: JourneyWrites<Row, Key, MemberRow>,
  stale: ReadonlySet<string>,
  input: {
    readonly reopenedJourneyIds: readonly string[];
    readonly next: NextJourneys<Row, Key, MemberRow>;
  },
): JourneyWrites<Row, Key, MemberRow> {
  if (stale.size === 0) return writes;
  return journeyWritesOf(
    input.reopenedJourneyIds,
    new Set(writes.unchangedJourneyIds.filter((id) => !stale.has(id))),
    input.next,
  );
}

/** The write a run makes of the journeys it reopened, given them as stored. */
export function diffReopenedJourneys<
  Row extends NextJourney,
  Key extends JourneyKeyRow,
  MemberRow extends JourneyMemberRow,
>(input: {
  readonly reopenedJourneyIds: readonly string[];
  readonly previous: ReadonlyMap<string, ExistingJourneySnapshot>;
  readonly next: NextJourneys<Row, Key, MemberRow>;
}): JourneyWrites<Row, Key, MemberRow> {
  return journeyWritesOf(
    input.reopenedJourneyIds,
    unchangedJourneysOf(input.previous, input.next),
    input.next,
  );
}
