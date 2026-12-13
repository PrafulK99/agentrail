import type { DatabaseExecutor, JourneyAlertResult } from '@agentrail/db';

import {
  createClickHouseSettledJourneysReader,
  settledReadCutoff,
  type RawStoreReader,
  type SettledJourneyListRow,
} from '../../adapters/raw-store/index.js';
import { ConfigurationError } from '../../errors/configuration-error.js';
import {
  countJobAgents,
  countJobFinishedAgents,
  countOutcomes,
  countSingleStopAgents,
  countStoppedAgents,
  countStoppedPerDay,
  listEarliestStopJourneys,
  listLatestStopJourneys,
  listStopFirstJourneyAgents,
  listStopJourneys,
  listUnstoredCountedOutcomes,
  listUnstoredOutcomes,
  listUnstoredStopOutcomes,
  listUnstoredStoppedDays,
  type OutcomeCountInput,
  type OutcomeWindow,
  type UnstoredOutcomes,
  type WorkspaceScope,
} from './repository.js';

/**
 * The Alerts page's reads of who walked a journey, wherever the journey is
 * stored. In `clickhouse_settled` the hot-window prune deletes a settled
 * journey from PostgreSQL once ClickHouse holds it, and its outcomes and
 * stops stay (`202611271300_decouple_alert_outcomes_fk`): a read that joined
 * `linked_journeys` keeps those rows and reads their journeys from
 * ClickHouse. Every other workspace reads PostgreSQL alone, as before.
 *
 * Every read here is given the pool, never a transaction of its caller's: a
 * workspace that splits reads its PostgreSQL part in a snapshot of its own
 * (`withSplit`), closed before its ClickHouse read.
 */

type SettledReader = ReturnType<typeof createClickHouseSettledJourneysReader>;

function settledOf(reader: RawStoreReader | undefined): SettledReader {
  if (reader === undefined)
    throw new ConfigurationError(
      'This process has no ClickHouse reader for a workspace whose settled journeys are in ClickHouse',
    );
  return createClickHouseSettledJourneysReader(reader);
}

/** Who walked a journey, as the Alerts page names them. */
function agentOf(head: SettledJourneyListRow): string | null {
  return head.actor_harness ?? head.actor_name;
}

/** These settled agents' journeys' columns by id, for the ids ClickHouse holds. */
async function settledHeads(
  reader: RawStoreReader | undefined,
  scope: WorkspaceScope,
  ids: readonly string[],
  cutoff: Date,
): Promise<Map<string, SettledJourneyListRow>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const heads = await settledOf(reader).findSettledJourneyHeads(scope, unique, {
    before: cutoff,
  });
  // The Alerts page reads agents' journeys alone, as its joins do.
  return new Map(
    heads
      .filter((head) => head.actor_kind === 'agent')
      .map((head) => [head.id, head]),
  );
}

/** Grouped counts of both stores as one, summed per group. */
function mergeCounts<Row extends { readonly count: number }>(
  rows: readonly Row[],
  keyOf: (row: Row) => string,
): Row[] {
  const merged = new Map<string, Row>();
  for (const row of rows) {
    const key = keyOf(row);
    const same = merged.get(key);
    merged.set(
      key,
      same === undefined ? row : { ...same, count: same.count + row.count },
    );
  }
  return [...merged.values()];
}

/**
 * A read's PostgreSQL part, with the split it reads at: for a workspace that
 * splits, in one repeatable-read snapshot with the split itself, so a flush
 * and prune committed meanwhile neither drops a journey from both stores nor
 * counts one in both. The snapshot closes before any ClickHouse read. A
 * workspace that does not split reads PostgreSQL alone, as before.
 */
async function withSplit<T>(
  db: DatabaseExecutor,
  scope: WorkspaceScope,
  read: (executor: DatabaseExecutor, cutoff: Date | null) => Promise<T>,
): Promise<{ readonly cutoff: Date | null; readonly rows: T }> {
  if ((await settledReadCutoff(db, scope)) === null)
    return { cutoff: null, rows: await read(db, null) };
  return db
    .transaction()
    .setIsolationLevel('repeatable read')
    .setAccessMode('read only')
    .execute(async (tx) => {
      const cutoff = await settledReadCutoff(tx, scope);
      return { cutoff, rows: await read(tx, cutoff) };
    });
}

/**
 * Grouped counts over stored journeys, and the outcomes these counts read
 * whose journey PostgreSQL no longer holds, counted by who walked their
 * settled journey in ClickHouse.
 */
async function countAcross<Row>(
  db: DatabaseExecutor,
  reader: RawStoreReader | undefined,
  input: WorkspaceScope & UnstoredOutcomes,
  stored: (executor: DatabaseExecutor) => Promise<Row[]>,
) {
  const { cutoff, rows } = await withSplit(db, input, async (executor, at) => ({
    stored: await stored(executor),
    unstored: at === null ? [] : await listUnstoredOutcomes(executor, input),
  }));
  return {
    stored: rows.stored,
    settled:
      cutoff === null
        ? []
        : await settledOf(reader).countSettledOutcomeAgents(
            input,
            rows.unstored,
            { before: cutoff },
          ),
  };
}

/** Outcomes counted per job, result, stop and answer in both periods. */
export async function readOutcomeCounts(
  db: DatabaseExecutor,
  reader: RawStoreReader | undefined,
  input: OutcomeCountInput,
): ReturnType<typeof countOutcomes> {
  const { cutoff, rows } = await withSplit(db, input, async (executor, at) => ({
    stored: await countOutcomes(executor, input),
    unstored:
      at === null ? [] : await listUnstoredCountedOutcomes(executor, input),
  }));
  if (cutoff === null || rows.unstored.length === 0) return rows.stored;
  const keyOf = (row: Omit<(typeof rows.unstored)[number], 'journey_id'>) =>
    JSON.stringify([
      row.kind,
      row.workflow_id,
      row.result,
      row.stop_id,
      row.answer,
      row.current,
    ]);
  const groups = new Map(rows.unstored.map((row) => [keyOf(row), row]));
  const counts = await settledOf(reader).countSettledAgentOutcomes(
    input,
    rows.unstored.map((row) => ({
      journey_id: row.journey_id,
      key: keyOf(row),
    })),
    { before: cutoff },
  );
  const settled = [...counts].flatMap(([key, count]) => {
    const group = groups.get(key);
    return group === undefined
      ? []
      : [
          {
            kind: group.kind,
            workflow_id: group.workflow_id,
            result: group.result,
            stop_id: group.stop_id,
            answer: group.answer,
            current: group.current,
            count,
          },
        ];
  });
  return mergeCounts([...rows.stored, ...settled], keyOf);
}

/** Stopped journeys of the later period per stop per UTC day the journey ended. */
export async function readStoppedPerDay(
  db: DatabaseExecutor,
  reader: RawStoreReader | undefined,
  input: WorkspaceScope & { readonly window: OutcomeWindow },
): ReturnType<typeof countStoppedPerDay> {
  const { cutoff, rows } = await withSplit(db, input, async (executor, at) => ({
    stored: await countStoppedPerDay(executor, input),
    unstored: at === null ? [] : await listUnstoredStoppedDays(executor, input),
  }));
  if (cutoff === null || rows.unstored.length === 0) return rows.stored;
  const keyOf = (row: {
    readonly stop_id: string | null;
    readonly day: string;
  }) => JSON.stringify([row.stop_id, row.day]);
  const groups = new Map(rows.unstored.map((row) => [keyOf(row), row]));
  const counts = await settledOf(reader).countSettledAgentOutcomes(
    input,
    rows.unstored.map((row) => ({
      journey_id: row.journey_id,
      key: keyOf(row),
    })),
    { before: cutoff },
  );
  const settled = [...counts].flatMap(([key, count]) => {
    const group = groups.get(key);
    return group === undefined
      ? []
      : [{ stop_id: group.stop_id, day: group.day, count }];
  });
  // In the day order PostgreSQL reads them in.
  return mergeCounts([...rows.stored, ...settled], keyOf).sort((a, b) =>
    a.day < b.day ? -1 : a.day > b.day ? 1 : 0,
  );
}

export async function readStoppedAgents(
  db: DatabaseExecutor,
  reader: RawStoreReader | undefined,
  input: WorkspaceScope & { readonly window: OutcomeWindow },
): ReturnType<typeof countStoppedAgents> {
  const { stored, settled } = await countAcross(
    db,
    reader,
    { ...input, which: 'stopped' },
    (executor) => countStoppedAgents(executor, input),
  );
  if (settled.length === 0) return stored;
  return mergeCounts(
    [
      ...stored,
      ...settled.map(({ stop_id, agent, model, proven, count }) => ({
        stop_id,
        agent,
        model,
        proven,
        count,
      })),
    ],
    (row) => JSON.stringify([row.stop_id, row.agent, row.model, row.proven]),
  );
}

export async function readJobAgents(
  db: DatabaseExecutor,
  reader: RawStoreReader | undefined,
  input: WorkspaceScope & { readonly window: OutcomeWindow },
): ReturnType<typeof countJobAgents> {
  const { stored, settled } = await countAcross(
    db,
    reader,
    { ...input, which: 'jobs' },
    (executor) => countJobAgents(executor, input),
  );
  if (settled.length === 0) return stored;
  return mergeCounts(
    [
      ...stored,
      ...settled.map((row) => ({
        ...row,
        // Read back from the outcome PostgreSQL stored.
        result: row.result as JourneyAlertResult | null,
      })),
    ],
    (row) =>
      JSON.stringify([
        row.workflow_id,
        row.result,
        row.stop_id,
        row.agent,
        row.model,
        row.proven,
      ]),
  );
}

/** One stop's stopped journeys in a span, by who walked them. */
export async function readSingleStopAgents(
  db: DatabaseExecutor,
  reader: RawStoreReader | undefined,
  input: WorkspaceScope & {
    readonly stopId: string;
    readonly from: Date;
    readonly to: Date;
  },
): ReturnType<typeof countSingleStopAgents> {
  const { stored, settled } = await countAcross(
    db,
    reader,
    { ...input, which: 'stop' },
    (executor) => countSingleStopAgents(executor, input),
  );
  if (settled.length === 0) return stored;
  return mergeCounts(
    [
      ...stored,
      ...settled.map(({ agent, model, proven, count }) => ({
        agent,
        model,
        proven,
        count,
      })),
    ],
    (row) => JSON.stringify([row.agent, row.model, row.proven]),
  );
}

/** The agents that finished one job in a span, by agent and model. */
export async function readJobFinishedAgents(
  db: DatabaseExecutor,
  reader: RawStoreReader | undefined,
  input: WorkspaceScope & {
    readonly workflowId: string;
    readonly from: Date;
    readonly to: Date;
  },
): ReturnType<typeof countJobFinishedAgents> {
  const { stored, settled } = await countAcross(
    db,
    reader,
    { ...input, which: 'finished' },
    (executor) => countJobFinishedAgents(executor, input),
  );
  if (settled.length === 0) return stored;
  return mergeCounts(
    [
      ...stored,
      ...settled.map(({ agent, model, count }) => ({ agent, model, count })),
    ],
    (row) => JSON.stringify([row.agent, row.model]),
  );
}

/**
 * A list's rows joined to their journeys, with the settled journeys of those
 * PostgreSQL no longer holds, by id.
 */
async function listAcross<
  Row extends { readonly journey_id: string; readonly stored: boolean },
>(
  db: DatabaseExecutor,
  reader: RawStoreReader | undefined,
  scope: WorkspaceScope,
  list: (
    executor: DatabaseExecutor,
    includeUnstored: boolean,
  ) => Promise<Row[]>,
) {
  const { cutoff, rows } = await withSplit(db, scope, (executor, at) =>
    list(executor, at !== null),
  );
  const heads =
    cutoff === null
      ? new Map<string, SettledJourneyListRow>()
      : await settledHeads(
          reader,
          scope,
          rows.filter((row) => !row.stored).map((row) => row.journey_id),
          cutoff,
        );
  return { rows, heads };
}

/** Per stop, the agent of the journey that raised its first alert. */
export async function readStopFirstJourneyAgents(
  db: DatabaseExecutor,
  reader: RawStoreReader | undefined,
  input: WorkspaceScope & { readonly stopIds: readonly string[] },
) {
  const { rows, heads } = await listAcross(
    db,
    reader,
    input,
    (executor, includeUnstored) =>
      listStopFirstJourneyAgents(executor, { ...input, includeUnstored }),
  );
  return rows.flatMap(({ stop_id, journey_id, agent, stored }) => {
    if (stored) return [{ stop_id, agent }];
    const head = heads.get(journey_id);
    return head === undefined ? [] : [{ stop_id, agent: agentOf(head) }];
  });
}

/**
 * A page of a stop's journeys with who walked each, the latest first. An
 * outcome whose journey neither store holds as an agent's is left out, as
 * the join leaves it out, and the next page of outcomes is read to fill its
 * place.
 */
export async function readStopJourneys(
  db: DatabaseExecutor,
  reader: RawStoreReader | undefined,
  input: Omit<Parameters<typeof listStopJourneys>[1], 'includeUnstored'>,
) {
  const page: {
    journey_id: string;
    ended_at: Date;
    agent: string | null;
  }[] = [];
  let after = input.after;
  for (;;) {
    // Sequential: each page of outcomes starts after the last one read.
    // eslint-disable-next-line no-await-in-loop
    const { rows, heads } = await listAcross(
      db,
      reader,
      input,
      (executor, includeUnstored) =>
        listStopJourneys(executor, { ...input, after, includeUnstored }),
    );
    for (const { journey_id, ended_at, agent, stored } of rows) {
      const head = stored ? undefined : heads.get(journey_id);
      if (stored) page.push({ journey_id, ended_at, agent });
      else if (head !== undefined)
        page.push({ journey_id, ended_at, agent: agentOf(head) });
    }
    const last = rows.at(-1);
    if (rows.length < input.limit || last === undefined) break;
    if (page.length >= input.limit) break;
    after = { at: last.ended_at, key: last.journey_id };
  }
  return page.slice(0, input.limit);
}

/** Outcomes of a stop whose journey PostgreSQL no longer holds, a page at a time. */
const UNSTORED_STOP_PAGE = 50;

/**
 * Per stop, the first of its outcomes whose journey PostgreSQL no longer
 * holds that ClickHouse holds as an agent's, in `order`: the candidate the
 * earliest or latest stop journey is, against the stored one.
 */
async function firstSettledAgentsOfStops(
  db: DatabaseExecutor,
  reader: RawStoreReader | undefined,
  scope: WorkspaceScope,
  stopIds: readonly string[],
  order: 'asc' | 'desc',
  cutoff: Date,
) {
  const found = new Map<
    string,
    {
      readonly journey_id: string;
      readonly ended_at: Date;
      readonly head: SettledJourneyListRow;
    }
  >();
  let pending = [...stopIds];
  for (let offset = 0; pending.length > 0; offset += UNSTORED_STOP_PAGE) {
    // Sequential: a stop's next page is read only while none so far is an agent's.
    // eslint-disable-next-line no-await-in-loop
    const rows = await listUnstoredStopOutcomes(db, {
      ...scope,
      stopIds: pending,
      order,
      offset,
      perStop: UNSTORED_STOP_PAGE,
    });
    if (rows.length === 0) break;
    // eslint-disable-next-line no-await-in-loop
    const heads = await settledHeads(
      reader,
      scope,
      rows.map((row) => row.journey_id),
      cutoff,
    );
    const read = new Map<string, number>();
    for (const row of rows) {
      read.set(row.stop_id, (read.get(row.stop_id) ?? 0) + 1);
      const head = heads.get(row.journey_id);
      if (!found.has(row.stop_id) && head !== undefined)
        found.set(row.stop_id, { ...row, head });
    }
    pending = pending.filter(
      (stopId) => !found.has(stopId) && read.get(stopId) === UNSTORED_STOP_PAGE,
    );
  }
  return found;
}

/** Whether `a` comes before `b` in `order`: by end, then journey id. */
function precedes(
  a: { readonly ended_at: Date; readonly journey_id: string },
  b: { readonly ended_at: Date; readonly journey_id: string },
  order: 'asc' | 'desc',
): boolean {
  const byEnd = a.ended_at.getTime() - b.ended_at.getTime();
  const byId =
    a.journey_id < b.journey_id ? -1 : a.journey_id > b.journey_id ? 1 : 0;
  const compared = byEnd !== 0 ? byEnd : byId;
  return order === 'asc' ? compared < 0 : compared > 0;
}

/**
 * Per stop, the earliest or latest journey that stopped there that either
 * store holds as an agent's: the stored one PostgreSQL chooses, or one
 * ClickHouse holds that comes before it.
 */
async function stopJourneyOf<
  Row extends {
    readonly stop_id: string | null;
    readonly journey_id: string;
    readonly ended_at: Date;
  },
>(
  db: DatabaseExecutor,
  reader: RawStoreReader | undefined,
  input: WorkspaceScope & { readonly stopIds: readonly string[] },
  order: 'asc' | 'desc',
  stored: (executor: DatabaseExecutor) => Promise<Row[]>,
) {
  const { cutoff, rows } = await withSplit(db, input, (executor) =>
    stored(executor),
  );
  const settled =
    cutoff === null
      ? new Map<
          string,
          {
            readonly journey_id: string;
            readonly ended_at: Date;
            readonly head: SettledJourneyListRow;
          }
        >()
      : await firstSettledAgentsOfStops(
          db,
          reader,
          input,
          input.stopIds,
          order,
          cutoff,
        );
  const storedOf = new Map(
    rows.flatMap((row) => (row.stop_id === null ? [] : [[row.stop_id, row]])),
  );
  return [...new Set([...storedOf.keys(), ...settled.keys()])]
    .sort()
    .map((stopId) => {
      const own = storedOf.get(stopId);
      const other = settled.get(stopId);
      return other !== undefined &&
        (own === undefined || precedes(other, own, order))
        ? { stopId, stored: undefined, settled: other }
        : { stopId, stored: own, settled: undefined };
    });
}

/**
 * Per stop, the earliest journey that stopped there that either store holds
 * as an agent's, with who walked it.
 */
export async function readEarliestStopJourneys(
  db: DatabaseExecutor,
  reader: RawStoreReader | undefined,
  input: WorkspaceScope & { readonly stopIds: readonly string[] },
) {
  const chosen = await stopJourneyOf(db, reader, input, 'asc', (executor) =>
    listEarliestStopJourneys(executor, { ...input, includeUnstored: false }),
  );
  return chosen.flatMap(({ stopId, stored, settled }) => {
    if (settled !== undefined)
      return [
        {
          stop_id: stopId,
          agent: agentOf(settled.head),
          model: settled.head.actor_model,
        },
      ];
    return stored === undefined
      ? []
      : [{ stop_id: stopId, agent: stored.agent, model: stored.model }];
  });
}

/** Per stop, the latest journey that stopped there, with who walked it. */
export async function readLatestStopJourneys(
  db: DatabaseExecutor,
  reader: RawStoreReader | undefined,
  input: WorkspaceScope & { readonly stopIds: readonly string[] },
) {
  const chosen = await stopJourneyOf(db, reader, input, 'desc', (executor) =>
    listLatestStopJourneys(executor, { ...input, includeUnstored: false }),
  );
  return chosen.flatMap(({ stopId, stored, settled }) => {
    if (settled !== undefined)
      return [
        {
          stop_id: stopId,
          journey_id: settled.journey_id,
          ended_at: settled.ended_at,
          agent: agentOf(settled.head),
        },
      ];
    return stored === undefined
      ? []
      : [
          {
            stop_id: stopId,
            journey_id: stored.journey_id,
            ended_at: stored.ended_at,
            agent: stored.agent,
          },
        ];
  });
}
