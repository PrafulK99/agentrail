import { databaseHooks } from '../../ports/database-hooks.js';
import { pipelineStorage } from '../../ports/pipeline-storage.js';
import type { JourneyStorageMode } from '../../ports/raw-pipeline.js';
import {
  type DB,
  type DatabaseExecutor,
  type Insertable,
  type JourneyLinkRefusal,
  type JourneySurface,
  sql,
} from '@agentrail/db';
import type { Linkage, LinkageConfig } from '@agentrail/capture-schema';
import type { ReopenRange } from '../../ports/linking-engine.js';
import type {
  RawCallBound,
  RawStoreMode,
} from '../../ports/raw-event-store.js';
import type { LinkingInputComparison } from './raw-input-comparison.js';
import type { TelemetryProjection } from './telemetry-projection.js';

interface WorkspaceScope {
  readonly orgId: string;
  readonly workspaceId: string;
}

/**
 * Rows one insert writes at most, by table: few enough to stay well under
 * PostgreSQL's 65,535 parameters (a journey row binds two dozen, a key four,
 * a member five, a revision seven), and few enough that no statement of a
 * large run's write nears the statement timeout. Each row of the larger
 * tables updates several indexes, and a run writes under its lock: an insert
 * of 5,000 keys into the 16-million-row `linked_journey_keys` ran past the
 * 30 s statement timeout on prod (Agentrail, 27 November 2026).
 */
const JOURNEYS_PER_INSERT = 500;
const KEYS_PER_INSERT = 1_000;
const MEMBERS_PER_INSERT = 1_000;
const REVISIONS_PER_INSERT = 1_000;

/**
 * Journeys one delete removes at most. Each takes its keys, members and
 * alert outcomes with it, so a run reopening a large backlog's journeys in
 * one statement ran past the 30 s statement timeout on prod (some 17,000
 * journeys, November 2026).
 */
const JOURNEYS_PER_DELETE = 500;

/**
 * Calls, or a call's telemetry work rows, one update marks linked at most: a
 * run takes up to `JOURNEY_LINKING_MAX_CALLS_PER_RUN` calls, and its work
 * rows up to the telemetry records it reads, so no one update grows with how
 * far a run reads into a backlog.
 */
export const ROWS_PER_MARK_LINKED = 1_000;

/**
 * Ids one read of the linking tables binds at most, in its `= any(...)`. A
 * run takes up to 10,000 calls, and the events, keys and journeys they reach
 * run to tens of thousands: bound in one statement, each of those reads ran
 * past the 30 s statement timeout on prod (Agentrail, 27 November 2026), so
 * every read is made this many ids at a time.
 */
export const IDS_PER_READ = 1_000;

/**
 * The work a pending call adds, as each pending partial index says it, word
 * for word, so the planner can use the index: a call ClickHouse does not hold
 * yet (`journey_ingest_calls_pending_unstored_idx`), and one it does, less
 * its unkeyed crawler visits (`journey_ingest_calls_pending_stored_work_idx`).
 */
const UNSTORED_WORK = sql<boolean>`(accepted > 0 or frame_batches > 0 or span_records > 0 or log_records > 0)`;
export const STORED_WORK = sql<boolean>`((accepted - crawler_events) > 0 or frame_batches > 0 or span_records > 0 or log_records > 0)`;

/**
 * The ledger calls with work no run has linked, of these workspaces (or of
 * every workspace, for the sweep), each branch on its own partial index:
 * those ClickHouse does not hold yet (`journey_ingest_calls_pending_unstored_idx`,
 * whose `crawler_events` is always 0, since only the ingest worker writes it
 * and it writes stored rows), and those it does, less a call of nothing but
 * unkeyed crawler visits (`journey_ingest_calls_pending_stored_work_idx`).
 * Together, every call with `(accepted - crawler_events) > 0 or
 * frame_batches > 0 or span_records > 0 or log_records > 0`, and never a
 * crawler-only call `clickhouse` mode leaves unlinked until retention.
 * Each predicate is its index's, word for word, so the planner can use it.
 */
export function pendingLedgerCalls(
  executor: DatabaseExecutor,
  scopes: readonly WorkspaceScope[] | 'all',
) {
  const branch = (stored: boolean) => {
    let query = executor
      .selectFrom('journey_ingest_calls')
      .select(['org_id', 'workspace_id', 'id', 'received_at'])
      .select(pipelineStorage(executor).stored().as('raw_ready'))
      .where('linked_run_id', 'is', null);
    query = stored
      ? query.where(pipelineStorage(executor).stored()).where(STORED_WORK)
      : query
          .where(sql<boolean>`not ${pipelineStorage(executor).stored()}`)
          .where(UNSTORED_WORK);
    if (scopes !== 'all')
      query = query.where((eb) =>
        eb.or(
          scopes.map((scope) =>
            eb.and([
              eb('org_id', '=', scope.orgId),
              eb('workspace_id', '=', scope.workspaceId),
            ]),
          ),
        ),
      );
    return query;
  };
  return branch(false).unionAll(branch(true));
}

/**
 * What linking reads of a live workspace: how long its journeys stay open,
 * and whether the stream layer is on. Nothing when the workspace is deleted
 * or its organization is not active.
 */
export async function findLiveWorkspaceLinking(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  options?: { readonly lockWorkspace?: boolean },
): Promise<{
  windowMinutes: number;
  streamLayer: boolean;
  mode: RawStoreMode;
  queueEnteredAt: Date | null;
  journeyStorageMode: JourneyStorageMode;
  settledJourneysFlushedBefore: Date | null;
} | null> {
  const query = executor
    .selectFrom('workspaces')
    .innerJoin('organizations', 'organizations.id', 'workspaces.org_id')
    .select([
      'workspaces.journey_window_minutes',
      'workspaces.journey_stream_layer',
      pipelineStorage(executor).mode('workspaces').as('pipelineMode'),
      pipelineStorage(executor).queuedAt.as('queuedAt'),
      pipelineStorage(executor).journeyMode.as('journeyMode'),
      pipelineStorage(executor).flushedBefore.as('flushedBefore'),
    ])
    .where('workspaces.org_id', '=', scope.orgId)
    .where('workspaces.id', '=', scope.workspaceId)
    .where('workspaces.deleted_at', 'is', null)
    .where('organizations.status', '=', 'active');
  const row = await (
    options?.lockWorkspace === true ? query.forShare('workspaces') : query
  ).executeTakeFirst();
  return row === undefined
    ? null
    : {
        windowMinutes: row.journey_window_minutes,
        streamLayer: row.journey_stream_layer,
        mode: row.pipelineMode,
        queueEnteredAt: row.queuedAt,
        journeyStorageMode: row.journeyMode,
        settledJourneysFlushedBefore: row.flushedBefore,
      };
}

/**
 * Makes one workspace's run writes go one after another, until the
 * transaction ends, so a write's check that the latest run is still the one
 * it read holds until it stores its own. Only run writes take it: the
 * collector and every other writer never wait on it.
 */
export async function lockRunWrites(
  tx: DatabaseExecutor,
  scope: WorkspaceScope,
): Promise<void> {
  await sql`select pg_advisory_xact_lock(hashtextextended(${`journey-linking:${scope.orgId}:${scope.workspaceId}`}, 0))`.execute(
    tx,
  );
}

/** The workspace's latest run, which the next run's write checks it still is. */
export async function findLatestRunId(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
): Promise<string | null> {
  const row = await executor
    .selectFrom('journey_linking_runs')
    .select('id')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .orderBy('started_at', 'desc')
    .orderBy('id', 'desc')
    .limit(1)
    .executeTakeFirst();
  return row?.id ?? null;
}

/** One page's rows: a bounded response however large the backlog. */
export const READ_PAGE = 1_000;

const PENDING_COLUMNS = [
  'id',
  'received_at',
  'frame_batches',
  'span_records',
  'log_records',
  'accepted',
  'linked_run_id',
] as const;

async function requiresStoredRaw(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
) {
  const workspace = await executor
    .selectFrom('workspaces')
    .select('id')
    .where('org_id', '=', scope.orgId)
    .where('id', '=', scope.workspaceId)
    .where(pipelineStorage(executor).mode(), 'in', [
      'clickhouse_reads',
      'clickhouse',
    ])
    .executeTakeFirst();
  return workspace !== undefined;
}

/** Where a keyset page of calls resumes: after this call, in receive order. */
interface CallCursor {
  readonly receivedAt: Date;
  readonly id: string;
}

/**
 * A workspace's pending calls, a branch per index that finds them, so a
 * page can be read from each without the others: the calls no run has
 * linked that ClickHouse holds (`journey_ingest_calls_pending_stored_work_idx`),
 * a call of nothing but unkeyed crawler visits and no frames, spans or logs
 * left out, since it has nothing to link; unless the workspace reads only
 * stored raw, those ClickHouse does not hold yet
 * (`journey_ingest_calls_pending_unstored_idx`); and the calls, linked or
 * not, holding telemetry work no run has linked
 * (`journey_telemetry_work_pending_idx`), each once however many traces it
 * holds. Reading only stored raw, a call waits on every branch for the
 * ledger to say stored. A call can be on two branches.
 */
function pendingBranches(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  storedOnly: boolean,
) {
  const calls = () =>
    executor
      .selectFrom('journey_ingest_calls')
      .select(PENDING_COLUMNS)
      .where('org_id', '=', scope.orgId)
      .where('workspace_id', '=', scope.workspaceId);
  const stored = calls()
    .where('linked_run_id', 'is', null)
    .where(pipelineStorage(executor).stored())
    .where(STORED_WORK);
  const unstored = calls()
    .where('linked_run_id', 'is', null)
    .where(sql<boolean>`not ${pipelineStorage(executor).stored()}`)
    .where(UNSTORED_WORK);
  const withWork = calls().where('id', 'in', pendingWork(executor, scope));
  return storedOnly
    ? {
        direct: [stored],
        withWork: withWork.where(pipelineStorage(executor).stored()),
      }
    : { direct: [stored, unstored], withWork };
}

/** The workspace's telemetry work no run has linked, a row a trace. */
function pendingWork(executor: DatabaseExecutor, scope: WorkspaceScope) {
  return executor
    .selectFrom('journey_telemetry_work')
    .select('call_id')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('linked_run_id', 'is', null);
}

/**
 * The workspace's pending calls in receive order, at most `limit` of them,
 * with what a run bounds its stretch by. Each branch is cut to the page on
 * its own index, in that order, before the branches are joined, so a page
 * reads `limit` calls a branch however large the backlog: ordered and cut
 * only after the join, PostgreSQL read and sorted every pending call of the
 * workspace for each page (1.2 s and a 63 MB sort on disk for 1.4 million
 * calls on prod, November 2026). The join drops a call two branches hold.
 */
function pendingCalls(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  read: {
    readonly storedOnly: boolean;
    readonly bound: RawCallBound | undefined;
    readonly after: CallCursor | null;
    readonly callId?: string;
    readonly limit: number;
  },
) {
  const { bound, after, callId, limit } = read;
  const page = (branch: ReturnType<typeof pendingBranches>['withWork']) => {
    let query = branch;
    if (bound !== undefined)
      query = query.where(
        sql<boolean>`(received_at, id) <= (${bound.receivedAt}::timestamptz, ${bound.id}::uuid)`,
      );
    if (after !== null)
      query = query.where(
        sql<boolean>`(received_at, id) > (${after.receivedAt}::timestamptz, ${after.id}::uuid)`,
      );
    if (callId !== undefined) query = query.where('id', '=', callId);
    return executor
      .selectFrom(
        query.orderBy('received_at').orderBy('id').limit(limit).as('branch'),
      )
      .select(PENDING_COLUMNS);
  };
  const { direct, withWork } = pendingBranches(
    executor,
    scope,
    read.storedOnly,
  );
  const pending = direct.reduce(
    (joined, branch) => joined.union(page(branch)),
    page(withWork),
  );
  return executor
    .selectFrom(pending.as('pending'))
    .select(PENDING_COLUMNS)
    .select(
      sql<number>`case when linked_run_id is null then accepted else 0 end`.as(
        'pending_events',
      ),
    )
    .select(sql<number>`span_records + log_records`.as('telemetry_records'))
    .orderBy('received_at')
    .orderBy('id')
    .limit(limit);
}

/** One call, as a page: empty once it is no longer pending. */
export async function findPendingCall(
  executor: DatabaseExecutor,
  input: WorkspaceScope & {
    readonly callId: string;
    readonly bound?: RawCallBound | undefined;
  },
) {
  const storedOnly =
    input.bound !== undefined || (await requiresStoredRaw(executor, input));
  return pendingCalls(executor, input, {
    storedOnly,
    bound: input.bound,
    after: null,
    callId: input.callId,
    limit: 1,
  }).execute();
}

/**
 * Calls that added events or frames no run has linked yet, oldest first, a
 * keyset page at a time. A call's receive time is written from
 * milliseconds, so the cursor's own time is exact.
 */
export async function findPendingCallsPage(
  executor: DatabaseExecutor,
  input: WorkspaceScope & {
    readonly after: CallCursor | null;
    readonly limit: number;
    readonly bound?: RawCallBound | undefined;
  },
) {
  const storedOnly =
    input.bound !== undefined || (await requiresStoredRaw(executor, input));
  return pendingCalls(executor, input, {
    storedOnly,
    bound: input.bound,
    after: input.after,
    limit: input.limit,
  }).execute();
}

/**
 * Whether any call is pending, as `findPendingCallsPage` reads them with no
 * bound, a branch at a time until one holds a call: each of the calls'
 * branches reads its first call in receive order off its own partial index,
 * and only when none holds one is the workspace's pending telemetry work
 * asked for any row whose call the page would read. Counting them instead
 * read every pending call, 1.3 s and 48 MB on disk for 1.4 million on prod
 * (November 2026), while the run that asked held the workspace's run lock.
 * The calls' branches keep their order: asked as `exists`, or unordered,
 * PostgreSQL may scan the whole table for a workspace with nothing pending.
 */
export async function hasPendingCalls(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
): Promise<boolean> {
  const storedOnly = await requiresStoredRaw(executor, scope);
  for (const branch of pendingBranches(executor, scope, storedOnly).direct) {
    // Sequential: the first branch holding a call answers for the rest.
    // eslint-disable-next-line no-await-in-loop
    const first = await branch
      .orderBy('received_at')
      .orderBy('id')
      .limit(1)
      .executeTakeFirst();
    if (first !== undefined) return true;
  }
  const work = await pendingWork(executor, scope)
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom('journey_ingest_calls')
          .select('journey_ingest_calls.id')
          .whereRef(
            'journey_ingest_calls.org_id',
            '=',
            'journey_telemetry_work.org_id',
          )
          .whereRef(
            'journey_ingest_calls.workspace_id',
            '=',
            'journey_telemetry_work.workspace_id',
          )
          .whereRef(
            'journey_ingest_calls.id',
            '=',
            'journey_telemetry_work.call_id',
          )
          .$if(storedOnly, (calls) =>
            calls.where(
              pipelineStorage(executor).stored('journey_ingest_calls'),
            ),
          ),
      ),
    )
    .limit(1)
    .executeTakeFirst();
  return work !== undefined;
}

/**
 * When the oldest call still pending in any of these workspaces was
 * received, in one query (the health observer's page); null when none is.
 * Pending means what `pendingBranches` means, raw stored or not: a call no
 * run has linked that added events, frames or telemetry, or one whose
 * telemetry work no run has linked. Each scope keeps both of its predicates.
 * The candidates come from the pending branches only, each on its pending
 * partial index, so the work grows with the backlog and never with settled
 * history.
 */
export async function findOldestPendingReceivedAt(
  executor: DatabaseExecutor,
  scopes: readonly WorkspaceScope[],
): Promise<Date | null> {
  if (scopes.length === 0) return null;
  const pending = executor
    .selectFrom(pendingLedgerCalls(executor, scopes).as('ledger'))
    .select(['org_id', 'workspace_id', 'id'])
    .union(
      executor
        .selectFrom('journey_telemetry_work')
        .select(['org_id', 'workspace_id', 'call_id as id'])
        .where((eb) =>
          eb.or(
            scopes.map((scope) =>
              eb.and([
                eb('org_id', '=', scope.orgId),
                eb('workspace_id', '=', scope.workspaceId),
              ]),
            ),
          ),
        )
        .where('linked_run_id', 'is', null),
    );
  const row = await executor
    .selectFrom(pending.as('p'))
    .innerJoin('journey_ingest_calls as c', (join) =>
      join
        .onRef('c.org_id', '=', 'p.org_id')
        .onRef('c.workspace_id', '=', 'p.workspace_id')
        .onRef('c.id', '=', 'p.id'),
    )
    .select((eb) => eb.fn.min('c.received_at').as('oldest'))
    .executeTakeFirst();
  return row?.oldest ?? null;
}

/**
 * Open journeys (received at or after the cutoff) holding one of these join
 * keys, by their SHA-256, a page at a time: those a new event joins through
 * a proof.
 */
export function findOpenJourneyIdsByKeyPage(
  executor: DatabaseExecutor,
  input: WorkspaceScope & {
    readonly settledBefore: Date;
    readonly keySha256s: readonly string[];
    readonly after: string | null;
    readonly limit: number;
  },
) {
  let query = executor
    .selectFrom('linked_journey_keys')
    .innerJoin('linked_journeys', (join) =>
      join
        .onRef('linked_journeys.org_id', '=', 'linked_journey_keys.org_id')
        .onRef(
          'linked_journeys.workspace_id',
          '=',
          'linked_journey_keys.workspace_id',
        )
        .onRef('linked_journeys.id', '=', 'linked_journey_keys.journey_id'),
    )
    .select('linked_journeys.id')
    .distinct()
    .where('linked_journey_keys.org_id', '=', input.orgId)
    .where('linked_journey_keys.workspace_id', '=', input.workspaceId)
    .where(
      'linked_journey_keys.key_sha256',
      '=',
      sql<string>`any(${input.keySha256s}::text[])`,
    )
    .where('linked_journeys.last_received_at', '>=', input.settledBefore);
  if (input.after !== null)
    query = query.where('linked_journeys.id', '>', input.after);
  return query.orderBy('linked_journeys.id').limit(input.limit).execute();
}

/**
 * Open journeys (received at or after the cutoff) whose span on the sources'
 * clocks overlaps one of these ranges, a page at a time: those a new event
 * can reach through the inferred layer. The ranges come disjoint and in
 * order (`reopenRanges`), at least one: the first bounds `end_ms` for
 * `linked_journeys_end_idx`, and each is compared as `double precision`, the
 * columns' own type, since a source's clock keeps fractions of a millisecond.
 */
export function findOpenJourneyIdsNearPage(
  executor: DatabaseExecutor,
  input: WorkspaceScope & {
    readonly settledBefore: Date;
    readonly ranges: readonly [ReopenRange, ...ReopenRange[]];
    readonly after: string | null;
    readonly limit: number;
  },
) {
  const fromMs = input.ranges.map((range) => range.fromMs);
  const toMs = input.ranges.map((range) => range.toMs);
  let query = executor
    .selectFrom('linked_journeys')
    .select('id')
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('last_received_at', '>=', input.settledBefore)
    .where('end_ms', '>=', input.ranges[0].fromMs)
    .where(
      sql<boolean>`exists (
        select 1
        from unnest(${fromMs}::double precision[], ${toMs}::double precision[])
          as reach (from_ms, to_ms)
        where end_ms >= reach.from_ms and start_ms <= reach.to_ms
      )`,
    );
  if (input.after !== null) query = query.where('id', '>', input.after);
  return query.orderBy('id').limit(input.limit).execute();
}

/**
 * Open journeys (received at or after the cutoff) holding one of these
 * events, a page at a time: those whose page views got frames.
 */
export function findOpenJourneyIdsByEventPage(
  executor: DatabaseExecutor,
  input: WorkspaceScope & {
    readonly settledBefore: Date;
    readonly eventIds: readonly string[];
    readonly after: string | null;
    readonly limit: number;
  },
) {
  let query = executor
    .selectFrom('linked_journey_members')
    .innerJoin('linked_journeys', (join) =>
      join
        .onRef('linked_journeys.org_id', '=', 'linked_journey_members.org_id')
        .onRef(
          'linked_journeys.workspace_id',
          '=',
          'linked_journey_members.workspace_id',
        )
        .onRef('linked_journeys.id', '=', 'linked_journey_members.journey_id'),
    )
    .select('linked_journeys.id')
    .distinct()
    .where('linked_journey_members.org_id', '=', input.orgId)
    .where('linked_journey_members.workspace_id', '=', input.workspaceId)
    .where(
      'linked_journey_members.event_id',
      '=',
      sql<string>`any(${input.eventIds}::text[])`,
    )
    .where('linked_journeys.last_received_at', '>=', input.settledBefore);
  if (input.after !== null)
    query = query.where('linked_journeys.id', '>', input.after);
  return query.orderBy('linked_journeys.id').limit(input.limit).execute();
}

/**
 * How many events these journeys hold between them, from their own counts:
 * what a run would read of them, known before any of them is read. Each
 * journey counts once, `IDS_PER_READ` journeys a read.
 */
export async function sumJourneyEvents(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly journeyIds: readonly string[] },
): Promise<number> {
  const sums = await readInChunks(
    [...new Set(input.journeyIds)],
    IDS_PER_READ,
    async (journeyIds) => {
      const row = await executor
        .selectFrom('linked_journeys')
        .select((eb) =>
          eb.fn.coalesce(eb.fn.sum('events'), sql`0`).as('events'),
        )
        .where('org_id', '=', input.orgId)
        .where('workspace_id', '=', input.workspaceId)
        .where('id', '=', sql<string>`any(${journeyIds}::text[])`)
        .executeTakeFirstOrThrow();
      return [Number(row.events)];
    },
  );
  return sums.reduce((sum, events) => sum + events, 0);
}

/**
 * How many live sources last said they capture each surface: one row a
 * surface, however many sources the workspace has.
 */
export async function countLiveSourcesBySurface(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
): Promise<Map<JourneySurface, number>> {
  const { rows } = await sql<{ surface: JourneySurface; sources: string }>`
    select captured.surface, count(*) as sources
    from journey_sources, unnest(journey_sources.surfaces) as captured (surface)
    where journey_sources.org_id = ${scope.orgId}
      and journey_sources.workspace_id = ${scope.workspaceId}
      and journey_sources.revoked_at is null
    group by captured.surface
  `.execute(executor);
  return new Map(rows.map((row) => [row.surface, Number(row.sources)]));
}

export function insertRun(
  executor: DatabaseExecutor,
  input: WorkspaceScope & {
    readonly startedAt: Date;
    readonly finishedAt: Date;
    readonly windowMinutes: number;
    readonly settledBefore: Date;
    readonly events: number;
    readonly newEvents: number;
    readonly reopenedJourneys: number;
    readonly journeys: number;
    readonly config: LinkageConfig;
    readonly model: string | null;
    readonly commitSha: string | null;
    readonly inference: Linkage['inference'];
    readonly quality: Linkage['quality'];
    readonly telemetry: Omit<TelemetryProjection, 'events'> & {
      readonly duplicates_dropped?: number;
      readonly raw_input_comparison?: LinkingInputComparison;
    };
    /** Why this run skipped its call; null on a run that linked. */
    readonly refusal: JourneyLinkRefusal | null;
  },
) {
  return executor
    .insertInto('journey_linking_runs')
    .values({
      org_id: input.orgId,
      workspace_id: input.workspaceId,
      started_at: input.startedAt,
      finished_at: input.finishedAt,
      window_minutes: input.windowMinutes,
      settled_before: input.settledBefore,
      events: input.events,
      new_events: input.newEvents,
      reopened_journeys: input.reopenedJourneys,
      journeys: input.journeys,
      config: JSON.stringify(input.config),
      model: input.model,
      commit_sha: input.commitSha,
      inference:
        input.inference === null ? null : JSON.stringify(input.inference),
      quality: JSON.stringify(input.quality),
      telemetry: JSON.stringify(input.telemetry),
      refusal: input.refusal,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
}

/** Marks these calls as linked by a run, `ROWS_PER_MARK_LINKED` a statement. */
export function markCallsLinked(
  executor: DatabaseExecutor,
  input: WorkspaceScope & {
    readonly callIds: readonly string[];
    readonly runId: string;
  },
): Promise<void> {
  return inChunks(input.callIds, ROWS_PER_MARK_LINKED, (callIds) =>
    executor
      .updateTable('journey_ingest_calls')
      .set({ linked_run_id: input.runId })
      .where('org_id', '=', input.orgId)
      .where('workspace_id', '=', input.workspaceId)
      .where('id', '=', sql<string>`any(${callIds}::uuid[])`)
      .where('linked_run_id', 'is', null)
      .execute(),
  );
}

/** Runs one statement per `size` rows, in order. */
export async function inChunks<Row>(
  rows: readonly Row[],
  size: number,
  statement: (chunk: Row[]) => Promise<unknown>,
): Promise<void> {
  for (let at = 0; at < rows.length; at += size)
    // One transaction's connection runs one statement at a time.
    // eslint-disable-next-line no-await-in-loop
    await statement(rows.slice(at, at + size));
}

/** Reads one statement per `size` values, in order, and joins their rows in that order. */
export async function readInChunks<Value, Row>(
  values: readonly Value[],
  size: number,
  read: (chunk: Value[]) => Promise<readonly Row[]>,
): Promise<Row[]> {
  const rows: Row[] = [];
  await inChunks(values, size, async (chunk) => {
    rows.push(...(await read(chunk)));
  });
  return rows;
}

/** These journeys' rows, every column a run writes but its run's id, with each row's version. */
function findJourneySnapshotRows(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  journeyIds: readonly string[],
) {
  return executor
    .selectFrom('linked_journeys')
    .select([
      'id',
      sql<string>`xmin::text`.as('version'),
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
      // node-postgres hands an enum array back as its text: `{edge,http}`.
      sql<JourneySurface[]>`surfaces::text[]`.as('surfaces'),
      'diagnostic_only',
      'detail',
    ])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', sql<string>`any(${journeyIds}::text[])`)
    .execute();
}

/**
 * These journeys as stored, `JOURNEYS_PER_DELETE` at a time, as
 * `deleteJourneys` takes them: every column a run writes but its run's id,
 * with the row's version (`xmin`), and their keys' hashes, a page at a time.
 * What a run compares the journeys it reopened against, so it rewrites only
 * those it changed.
 */
export async function readJourneySnapshots(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  journeyIds: readonly string[],
  size: number = READ_PAGE,
) {
  const journeys: Awaited<ReturnType<typeof findJourneySnapshotRows>> = [];
  const keys: { journey_id: string; key_sha256: string }[] = [];
  for (let at = 0; at < journeyIds.length; at += JOURNEYS_PER_DELETE) {
    const batch = journeyIds.slice(at, at + JOURNEYS_PER_DELETE);
    // Sequential throughout: a batch at a time, and each page of its keys
    // starts after the last key of the one before.
    // eslint-disable-next-line no-await-in-loop
    journeys.push(...(await findJourneySnapshotRows(executor, scope, batch)));
    let after: { journeyId: string; keySha256: string } | null = null;
    for (;;) {
      let query = executor
        .selectFrom('linked_journey_keys')
        .select(['journey_id', 'key_sha256'])
        .where('org_id', '=', scope.orgId)
        .where('workspace_id', '=', scope.workspaceId)
        .where('journey_id', '=', sql<string>`any(${batch}::text[])`);
      if (after !== null)
        query = query.where(
          sql<boolean>`(journey_id, key_sha256) > (${after.journeyId}, ${after.keySha256})`,
        );
      // eslint-disable-next-line no-await-in-loop
      const page = await query
        .orderBy('journey_id')
        .orderBy('key_sha256')
        .limit(size)
        .execute();
      keys.push(...page);
      const last = page.at(-1);
      if (page.length < size || last === undefined) break;
      after = { journeyId: last.journey_id, keySha256: last.key_sha256 };
    }
  }
  return { journeys, keys };
}

/**
 * Of these journeys, each with the row version a run read of it, the ones no
 * longer stored in that version, `JOURNEYS_PER_DELETE` at a time: changed or
 * deleted since by an operator's relabel or read removal, which write under
 * the run lock without storing a run, so `findLatestRunId` cannot tell.
 */
export async function findStaleJourneys(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  journeys: readonly { readonly id: string; readonly version: string }[],
): Promise<string[]> {
  const stale: string[] = [];
  await inChunks(journeys, JOURNEYS_PER_DELETE, async (chunk) => {
    const { rows } = await sql<{ id: string }>`
      select read.id
      from unnest(
        ${chunk.map((journey) => journey.id)}::text[],
        ${chunk.map((journey) => journey.version)}::text[]
      ) as read (id, version)
      left join linked_journeys journey
        on journey.org_id = ${scope.orgId}
        and journey.workspace_id = ${scope.workspaceId}
        and journey.id = read.id
      where journey.id is null or journey.xmin::text <> read.version
    `.execute(executor);
    stale.push(...rows.map((row) => row.id));
  });
  return stale;
}

/**
 * Removes journeys a run replaces; their keys and members go with them by
 * cascade, and their alert outcomes in the same statement, so the alerts
 * pass reads the journey the run stores again.
 */
export function deleteJourneys(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly journeyIds: readonly string[] },
): Promise<void> {
  return inChunks(input.journeyIds, JOURNEYS_PER_DELETE, async (journeyIds) => {
    await sql`
      with outcomes as (
        delete from journey_alert_outcomes
        where org_id = ${input.orgId}
          and workspace_id = ${input.workspaceId}
          and journey_id = any(${journeyIds}::text[])
      )
      delete from linked_journeys
      where org_id = ${input.orgId}
        and workspace_id = ${input.workspaceId}
        and id = any(${journeyIds}::text[])
    `.execute(executor);
  });
}

export function insertJourneys(
  executor: DatabaseExecutor,
  rows: readonly Insertable<DB['linked_journeys']>[],
): Promise<void> {
  return inChunks(rows, JOURNEYS_PER_INSERT, (chunk) =>
    executor.insertInto('linked_journeys').values(chunk).execute(),
  );
}

export function insertMembers(
  executor: DatabaseExecutor,
  rows: readonly Insertable<DB['linked_journey_members']>[],
): Promise<void> {
  return inChunks(rows, MEMBERS_PER_INSERT, (chunk) =>
    executor.insertInto('linked_journey_members').values(chunk).execute(),
  );
}

/** What each stored journey's events join on; they go when it does. */
export function insertJourneyKeys(
  executor: DatabaseExecutor,
  rows: readonly Insertable<DB['linked_journey_keys']>[],
): Promise<void> {
  return inChunks(rows, KEYS_PER_INSERT, (chunk) =>
    executor.insertInto('linked_journey_keys').values(chunk).execute(),
  );
}

export async function insertCoverage(
  executor: DatabaseExecutor,
  rows: readonly Insertable<DB['journey_linking_coverage']>[],
): Promise<void> {
  await executor.insertInto('journey_linking_coverage').values(rows).execute();
}

export function insertRevisions(
  executor: DatabaseExecutor,
  rows: readonly Insertable<DB['journey_linking_revisions']>[],
): Promise<void> {
  return inChunks(rows, REVISIONS_PER_INSERT, (chunk) =>
    executor.insertInto('journey_linking_revisions').values(chunk).execute(),
  );
}

/**
 * Workspaces with a pending call (one that added events or frames and no
 * run has linked), across tenants, a keyset page at a time by workspace id:
 * the sweep's one read, the bounded exception in `agentrail/packages/db/AGENTS.md`.
 * Only an undeleted workspace of an active organization is named; each is
 * then linked under both of its predicates.
 */
export function findWorkspacesWithPendingCalls(
  executor: DatabaseExecutor,
  page: {
    readonly after: string | null;
    readonly limit: number;
    readonly includeUnstored?: boolean;
  },
) {
  const pending = executor
    .selectFrom(pendingLedgerCalls(executor, 'all').as('ledger'))
    .select(['org_id', 'workspace_id'])
    .select('raw_ready')
    .union(
      executor
        .selectFrom('journey_telemetry_work as w')
        .innerJoin('journey_ingest_calls as c', (join) =>
          join
            .onRef('c.org_id', '=', 'w.org_id')
            .onRef('c.workspace_id', '=', 'w.workspace_id')
            .onRef('c.id', '=', 'w.call_id'),
        )
        .select(['w.org_id', 'w.workspace_id'])
        .select(pipelineStorage(executor).stored('c').as('raw_ready'))
        .where('w.linked_run_id', 'is', null),
    );
  let query = executor
    .selectFrom(pending.as('pending'))
    .innerJoin('workspaces', (join) =>
      join
        .onRef('workspaces.org_id', '=', 'pending.org_id')
        .onRef('workspaces.id', '=', 'pending.workspace_id'),
    )
    .innerJoin('organizations', 'organizations.id', 'workspaces.org_id')
    .select(['pending.org_id as orgId', 'pending.workspace_id as workspaceId'])
    .distinct()
    .where('workspaces.deleted_at', 'is', null)
    .where('organizations.status', '=', 'active');
  if (page.includeUnstored !== true)
    query = query.where((eb) =>
      eb.or([
        eb('pending.raw_ready', '=', true),
        eb(pipelineStorage(executor).mode('workspaces'), 'not in', [
          'clickhouse_reads',
          'clickhouse',
        ]),
      ]),
    );
  if (page.after !== null)
    query = query.where('pending.workspace_id', '>', page.after);
  return query.orderBy('pending.workspace_id').limit(page.limit).execute();
}

export function findLinkedEventIds(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  eventIds: readonly string[],
) {
  return executor
    .selectFrom('linked_journey_members')
    .select('event_id')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('event_id', '=', sql<string>`any(${eventIds}::text[])`)
    .execute();
}

export async function newestRawCall(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  storedOnly: boolean,
): Promise<RawCallBound | null> {
  let query = executor
    .selectFrom('journey_ingest_calls')
    .select(['id', 'received_at as receivedAt'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId);
  if (storedOnly) query = query.where(pipelineStorage(executor).stored());
  return (
    (await query
      .orderBy('received_at', 'desc')
      .orderBy('id', 'desc')
      .limit(1)
      .executeTakeFirst()) ?? null
  );
}

export async function findRawWatermarkGap(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  from: Date,
  bound: RawCallBound,
): Promise<{ id: string; dead_lettered: boolean } | undefined> {
  const calls = executor
    .selectFrom('journey_ingest_calls')
    .select('id')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where(sql<boolean>`not ${pipelineStorage(executor).stored()}`)
    .where('received_at', '>=', from)
    .where(
      sql<boolean>`(received_at, id) <= (${bound.receivedAt}::timestamptz, ${bound.id}::uuid)`,
    );
  // Each branch uses its own partial index. A dead letter ends the wait even
  // if another call is still queued.
  const deadLettered = calls
    .select(sql<boolean>`true`.as('dead_lettered'))
    .where(pipelineStorage(executor).deadLettered)
    .limit(1);
  const waiting = calls
    .select(sql<boolean>`false`.as('dead_lettered'))
    .where(sql<boolean>`not ${pipelineStorage(executor).deadLettered}`)
    .limit(1);
  const { rows } = await sql<{ id: string; dead_lettered: boolean }>`
    (${deadLettered}) union all (${waiting})
  `.execute(executor);
  return rows.find((gap) => gap.dead_lettered) ?? rows[0];
}

export async function readPgSnapshot(
  executor: DatabaseExecutor,
): Promise<string> {
  const snapshot = await executor
    .selectNoFrom(sql<string>`pg_current_snapshot()::text`.as('snapshot'))
    .executeTakeFirstOrThrow();
  return snapshot.snapshot;
}

export async function hasRawCallsOutsideSnapshot(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  bound: RawCallBound,
  snapshot: string,
): Promise<boolean> {
  // Tuple xmin is 32-bit. Lift it to the most recent epoch before this
  // statement's snapshot xmax, which is past every visible commit.
  const xidEpoch = sql`(select pg_snapshot_xmax(pg_current_snapshot())::text::bigint)`;
  const call = await executor
    .selectFrom('journey_ingest_calls')
    .select('id')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where(
      sql<boolean>`(received_at, id) <= (${bound.receivedAt}::timestamptz, ${bound.id}::uuid)`,
    )
    .where(
      sql<boolean>`not pg_visible_in_snapshot(
      (${xidEpoch} - 1 - ((${xidEpoch} - 1 - xmin::text::bigint) & 4294967295))::text::xid8,
      ${snapshot}::pg_snapshot
    )`,
    )
    .limit(1)
    .executeTakeFirst();
  return call !== undefined;
}

export async function recordLinkingInputDifference(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  input: {
    readonly runId: string;
    readonly startedAt: Date;
    readonly checkedAt: Date;
    readonly difference: Extract<
      LinkingInputComparison,
      { outcome: 'differed' }
    >;
  },
) {
  await databaseHooks(executor)?.recordLinkingInputDifference(
    executor,
    scope,
    input,
  );
}

/** The ledger calls no linking run has linked yet, as the linker reads them. */
export async function countPendingCalls(
  db: DatabaseExecutor,
  scope: WorkspaceScope,
): Promise<number> {
  const row = await db
    .selectFrom(pendingLedgerCalls(db, [scope]).as('pending'))
    .select((eb) => eb.fn.countAll<string>().as('count'))
    .executeTakeFirstOrThrow();
  return Number(row.count);
}
