import { createHash } from 'node:crypto';

import type { DatabaseRuntime, JourneySurface } from '@agentrail/db';
import { joinKeysOf } from '@agentrail/journey-linker';
import {
  clientAddress,
  linkageEventSchema,
  type LinkageEvent,
} from '@agentrail/capture-schema';

import {
  accessContextService,
  type AccessContextService,
} from '../../access/access-context-service.js';
import type {
  LinkRefusal,
  LinkingEngine,
  ReopenReach,
} from '../../ports/linking-engine.js';
import { rawCrawlerOf } from './actors.js';
import { storedBehaviourOf, storedIdentityOf } from './behaviour.js';
import {
  diffReopenedJourneys,
  journeySnapshotsOf,
  replacingStale,
} from './diff.js';
import { chooseFrameBatches } from './frames.js';
import {
  coverageOf,
  journeysOf,
  revisionsOf,
  type Placement,
  type StepDriver,
} from './output.js';
import {
  deleteJourneys,
  READ_PAGE,
  findLatestRunId,
  findLinkedEventIds,
  countLiveSourcesBySurface,
  findLiveWorkspaceLinking,
  findOpenJourneyIdsByEventPage,
  findOpenJourneyIdsByKeyPage,
  findOpenJourneyIdsNearPage,
  findPendingCall,
  findPendingCallsPage,
  findStaleJourneys,
  findWorkspacesWithPendingCalls,
  hasPendingCalls,
  insertCoverage,
  insertJourneyKeys,
  insertJourneys,
  insertMembers,
  insertRevisions,
  insertRun,
  lockRunWrites,
  markCallsLinked,
  newestRawCall,
  readJourneySnapshots,
  readPgSnapshot,
  recordLinkingInputDifference,
  sumJourneyEvents,
} from './repository.js';
import {
  projectTelemetry,
  telemetryByJourney,
} from './telemetry-projection.js';
import {
  findPendingTelemetryWork,
  markTelemetryWorkLinked,
} from './telemetry-repository.js';
import {
  readTelemetry,
  selectTelemetryWork,
  TELEMETRY_LIMITS,
} from './telemetry-snapshot.js';
import {
  rawStoreFor,
  type ClickHouseSettledJourneysWriter,
  type RawStoreReader,
} from '../../adapters/raw-store/index.js';
import type { QueueBacklogProbe } from '../../ports/queue-backlog-probe.js';
import {
  flushSettledJourneysAfterCommit,
  type FlushSettledJourneysResult,
  type SettledPruneReader,
} from './settled-flush.js';
import {
  readsClickHouse,
  type RawCallBound,
  type RawEventStore,
} from '../../ports/raw-event-store.js';
import {
  compareLinkingInputs,
  verifyCallCounts,
  type ComparisonFailure,
  type LinkingInputComparison,
  type LinkingInputs,
} from './raw-input-comparison.js';
import { withDatabaseErrorTranslation } from '../../errors/database-error.js';
import { InvariantViolationError } from '../../errors/index.js';
import { listHarnessOf } from './identity.js';
import { addMember, noMemberFacts, rawFactsOf } from './raw-facts.js';
import {
  MAX_CALLS_PER_RUN_DEFAULT,
  NEW_EVENTS_PER_RUN,
  TARGET_EVENTS_PER_RUN_DEFAULT,
} from './run-limits.js';
import {
  findWorkspacesLinkedSince,
  hasWorkReceivedBy,
} from './stall-repository.js';
import { summaryOf } from './summary.js';

/**
 * The SHA-256 a join key is stored and found by. A key holds an id as its
 * source sent it, which nothing bounds, and PostgreSQL indexes at most
 * 2,704 bytes; keys are only compared, so their hashes do the same work.
 */
function joinKeySha256(key: string): string {
  return createHash('sha256').update(key, 'utf8').digest('hex');
}

export interface WorkspaceScope {
  readonly orgId: string;
  readonly workspaceId: string;
}

/** A keyset page of workspaces: those after a workspace id, in id order. */
export interface WorkspacePage {
  readonly after: string | null;
  readonly limit: number;
}

/**
 * What one step of the linking job tries. A step that cannot link hands back
 * the next, smaller thing to try (`fall-back`), each read from a fresh
 * snapshot, so a slow worker failure is never repeated inside one step.
 */
export type LinkAttempt =
  /** The earliest pending calls, at most this many, with the inferred layer. */
  | { readonly kind: 'whole'; readonly maxCalls: number }
  /**
   * One call a whole link would not take, by proofs alone, reopening only the
   * journeys sharing a join key with it: a proofs-only rebuild of a journey
   * reached by time would dissolve what the inferred layer joined there.
   */
  | { readonly kind: 'proofs-only'; readonly callId: string }
  /** One call no link will take: marked linked, joining nothing, and reported. */
  | {
      readonly kind: 'skip';
      readonly callId: string;
      readonly refusal: LinkRefusal;
      readonly detail: string;
    };

/**
 * How long a run that stored took, by phase, in milliseconds: reading and
 * linking before its write transaction, and the transaction itself, which
 * holds the workspace's run lock.
 */
export interface LinkTimings {
  readonly readLinkMs: number;
  readonly writeTxMs: number;
}

/**
 * Where a run's reading and linking went, in milliseconds, inside its
 * `readLinkMs`: its new events (from the raw store, less those PostgreSQL
 * already links), the open journeys they reach (PostgreSQL, and the raw
 * store's framed pages), those journeys' members (the raw store), and the
 * reopened journeys as stored (PostgreSQL), read while the worker links,
 * so those two overlap. The worker's time includes any wait for a free one
 * (`LINK_LIMITS.workers`). A stretch read again at half its calls adds each
 * read's time again; a phase the run never reached is 0.
 */
export interface LinkPhases {
  readonly readNewEventsMs: number;
  readonly readReachableMs: number;
  readonly readMembersMs: number;
  readonly readSnapshotsMs: number;
  readonly linkWorkerMs: number;
}

export type LinkOutcome =
  /** The workspace is deleted, or its organization is not active. */
  | { readonly kind: 'workspace-gone' }
  /** No call is waiting: an earlier run already linked them. */
  | { readonly kind: 'up-to-date' }
  /** The call this attempt named is no longer pending; others may be. */
  | { readonly kind: 'call-gone' }
  | ({
      readonly kind: 'linked';
      readonly runId: string;
      readonly events: number;
      readonly newEvents: number;
      readonly journeys: number;
      /** Reopened journeys it computed exactly as stored, and left as they were. */
      readonly unchangedJourneys: number;
      /** Reopened journeys it deleted: every other one it reopened. */
      readonly deletedJourneys: number;
      /** Journeys it inserted: every one it computed but those left. */
      readonly insertedJourneys: number;
      /** Whether this run left pending calls for the next: those after a gap. */
      readonly hasMoreCalls: boolean;
    } & LinkTimings &
      LinkPhases)
  /** The linker would not take this attempt; nothing was stored. */
  | ({
      readonly kind: 'fall-back';
      readonly next: LinkAttempt;
      readonly refusal: LinkRefusal;
      /** The linker's own error or the counts, for the logs. */
      readonly detail: string;
    } & LinkPhases)
  /** A call no link would take was marked linked and joined nothing. */
  | ({
      readonly kind: 'skipped';
      readonly runId: string;
      readonly refusal: LinkRefusal;
      readonly hasMoreCalls: boolean;
    } & LinkTimings);

export interface JourneyLinkingService {
  /**
   * Links the workspace's earliest pending calls with the journeys open to
   * them, from scratch, and stores the result in place of those journeys,
   * with who drove each browser step read from the frames it has. A reopened
   * journey that comes out exactly as stored is left as it was. Calls
   * after a gap longer than the window, or past a run's cap on new events,
   * are left for the next run. When the linker refuses, the answer names
   * the next attempt, which the caller makes as a step of its own: half the
   * calls down to one, then that call by proofs alone, then skipped. A run
   * after one that stored anything starts from the normal size again.
   */
  link(scope: WorkspaceScope, attempt?: LinkAttempt): Promise<LinkOutcome>;
  /** Workspaces with a call no run has linked, across tenants, a page at a time. */
  pendingWorkspaces(page: WorkspacePage): Promise<WorkspaceScope[]>;
  /**
   * Of these workspaces, in the order given, those stalled since `since`:
   * holding work a run could take that was received at or before it, and
   * having stored no run that started since. A quiet workspace's call that
   * has not waited that long yet is not a stall: its debounced run may not
   * have come. The sweep's check, over the scopes it found pending.
   */
  workspacesStalledSince(
    scopes: readonly WorkspaceScope[],
    since: Date,
  ): Promise<WorkspaceScope[]>;
}

/**
 * Another run stored this workspace's journeys while this one was linking
 * them. Its read is out of date; a retry reads again and links what is left.
 */
export class LinkingSupersededError extends Error {
  override readonly name = 'LinkingSupersededError';
}

/**
 * The linker refused a call on its own and by proofs alone: input it cannot
 * read honestly, such as one span id on two events, or one too large for any
 * link. The call was skipped so it blocks nothing behind it; this reports
 * what was lost, since the run row alone would never reach anyone.
 */
export class JourneyLinkRefusedError extends Error {
  override readonly name = 'JourneyLinkRefusedError';
}

/**
 * The link and the read of the reopened journeys beside it both failed; its
 * cause holds both failures.
 */
export class JourneyLinkAndReadFailedError extends Error {
  override readonly name = 'JourneyLinkAndReadFailedError';
}

/**
 * The link and the read beside it, once both have settled; a failure of
 * either is thrown only then. The worker has no way to be stopped, so a run
 * that ended at the read's failure would leave it linking, with its heap,
 * after Inngest had given the workspace's linking slot to the next run; and
 * a run that ended at the linker's would leave the read paging.
 */
export async function linkBesideRead<Linked, Read>(
  linking: Promise<Linked>,
  reading: Promise<Read>,
): Promise<[Linked, Read]> {
  const [linked, read] = await Promise.allSettled([linking, reading]);
  if (linked.status === 'rejected' && read.status === 'rejected')
    throw new JourneyLinkAndReadFailedError(
      'Linking the workspace and reading the journeys it reopened both failed',
      { cause: new AggregateError([linked.reason, read.reason]) },
    );
  if (linked.status === 'rejected') throw linked.reason;
  if (read.status === 'rejected') throw read.reason;
  return [linked.value, read.value];
}

const MINUTE_MS = 60_000;

/**
 * Events one run holds at most, new and reopened together with the signed-in
 * steps read beside them. Engines that score pairs bound that work separately.
 * New and reopened events are counted before a reopened
 * member is read, and the signed-in steps stop being read once they pass it,
 * so it keeps what the API reads bounded, and it is what bounds a link that
 * scores no pairs. A journey that never goes quiet
 * never settles, so runs can reopen it whole as it grows.
 */
export const EVENTS_PER_RUN = 25_000;

/**
 * The frames a run reads of one page view at most, and again after each
 * WebMCP tool call on its tab: its earliest whole batches
 * (`chooseFrameBatches`). The script records every mouse move, so a page a
 * person keeps open holds frames without bound, while a verdict needs
 * three clicks or ten key presses; a page view is judged on how it was
 * first used, and on how it was first used after each handoff. At the
 * script's 400 frames a batch this is 25 batches, minutes of a hand
 * moving.
 */
const FRAMES_PER_PAGE_VIEW = 10_000;

/**
 * The frames a run reads in all, past which it reads a shorter stretch of
 * calls, down to one, which falls back before the read with its counts. A
 * frame as PostgreSQL hands it to the API takes about 160 bytes of heap,
 * and about 360 in the linking worker, which holds the copy sent to it and
 * the one it reads for itself (measured 2026-11-04 on Node 24, one million
 * frames: 155 MB and 341 MB). So this many take about 160 MB in the API
 * and 360 MB of the worker, beside the run's events. These are estimates,
 * not a memory guarantee; frame payloads are read only after the chosen
 * batches fit this budget.
 */
const FRAMES_PER_RUN = 1_000_000;

type PendingCall = Awaited<ReturnType<typeof findPendingCall>>[number];
type Executor = Parameters<typeof hasPendingCalls>[0];
type LinkingSettings = NonNullable<
  Awaited<ReturnType<typeof findLiveWorkspaceLinking>>
>;
type ReadAttempt = Exclude<LinkAttempt, { readonly kind: 'skip' }>;
type ReadContext = {
  readonly executor: Executor;
  readonly raw: RawEventStore;
  readonly parts?: LinkingInputs;
  /** Where the reads' time is added up (`timed`). */
  readonly phases: PhaseClock;
  readonly checkCalls: boolean;
  /**
   * `clickhouse` mode: unkeyed crawler visits are counted and not linked. A crawler-only call is never pending; a mixed call's
   * crawler events are dropped here, after its count check counted them.
   */
  readonly dropCrawlers: boolean;
};

/** The time a run has spent in each of its phases so far, unrounded. */
type PhaseClock = { -readonly [Phase in keyof LinkPhases]: number };

function phaseClock(): PhaseClock {
  return {
    readNewEventsMs: 0,
    readReachableMs: 0,
    readMembersMs: 0,
    readSnapshotsMs: 0,
    linkWorkerMs: 0,
  };
}

/** Adds what `work` took, settled either way, to its phase. */
async function timed<Result>(
  clock: PhaseClock,
  phase: keyof LinkPhases,
  work: () => Promise<Result>,
): Promise<Result> {
  const started = performance.now();
  try {
    return await work();
  } finally {
    clock[phase] += performance.now() - started;
  }
}

function phasesOf(clock: PhaseClock): LinkPhases {
  return {
    readNewEventsMs: Math.round(clock.readNewEventsMs),
    readReachableMs: Math.round(clock.readReachableMs),
    readMembersMs: Math.round(clock.readMembersMs),
    readSnapshotsMs: Math.round(clock.readSnapshotsMs),
    linkWorkerMs: Math.round(clock.linkWorkerMs),
  };
}

/** A run's phases, from when it started and when its write began, to now. */
function elapsed(started: number, writing: number): LinkTimings {
  const finished = performance.now();
  return {
    readLinkMs: Math.round(writing - started),
    writeTxMs: Math.round(finished - writing),
  };
}

const counted = (n: number, one: string, many: string) =>
  `${String(n)} ${n === 1 ? one : many}`;

/** What a window past the events held: the counts an operator reads. */
function tooManyEventsDetail(
  stretch: {
    readonly callIds: readonly string[];
    readonly newEvents: number;
    readonly reopenedJourneys: number;
    readonly reopenedEvents: number;
    readonly witnesses: number;
  },
  eventsPerRun: number,
): string {
  const held = stretch.newEvents + stretch.reopenedEvents + stretch.witnesses;
  const beside =
    stretch.witnesses === 0
      ? ''
      : `, with ${counted(stretch.witnesses, 'signed-in step', 'signed-in steps')} read beside them`;
  return `The window holds ${String(held)} events, past the ${String(eventsPerRun)} a link takes: ${String(stretch.newEvents)} new in ${counted(stretch.callIds.length, 'call', 'calls')} and ${String(stretch.reopenedEvents)} in ${counted(stretch.reopenedJourneys, 'reopened journey', 'reopened journeys')}${beside}.`;
}

/** As `tooManyEventsDetail`, for a window whose chosen frames pass the run's. */
function tooManyFramesDetail(
  stretch: {
    readonly callIds: readonly string[];
    readonly openJourneyIds: readonly string[];
    readonly pageViews: number;
    readonly chosen: { readonly frames: number };
  },
  framesPerRun: number,
): string {
  return `The window holds ${String(stretch.chosen.frames)} frames of ${counted(stretch.pageViews, 'page view', 'page views')}, past the ${String(framesPerRun)} a link takes, in ${counted(stretch.callIds.length, 'call', 'calls')} and ${counted(stretch.openJourneyIds.length, 'reopened journey', 'reopened journeys')}.`;
}

/** As `tooManyEventsDetail`, for a window whose journeys' traces cannot all be read. */
function tooManySpansDetail(
  stretch: {
    readonly callIds: readonly string[];
    readonly openJourneyIds: readonly string[];
  },
  spansPerRun: number,
): string {
  return `The window's reopened journeys hold more than the ${String(spansPerRun)} spans a link reads, in ${counted(stretch.callIds.length, 'call', 'calls')} and ${counted(stretch.openJourneyIds.length, 'reopened journey', 'reopened journeys')}.`;
}

/**
 * What to try after a refusal: half the calls while there are several, then
 * the one call by proofs alone if it was only too large, then skipping it.
 * A refusal of anything else is in the input, and proofs would read it too.
 */
function nextAttempt(
  attempt: Exclude<LinkAttempt, { readonly kind: 'skip' }>,
  callIds: readonly string[],
  refusal: LinkRefusal,
  detail: string,
): LinkAttempt {
  const [callId] = callIds;
  if (callId === undefined)
    throw new InvariantViolationError('A refused stretch holds no call.');
  if (callIds.length > 1)
    return { kind: 'whole', maxCalls: Math.ceil(callIds.length / 2) };
  return attempt.kind === 'whole' && refusal === 'too-large'
    ? { kind: 'proofs-only', callId }
    : { kind: 'skip', callId, refusal, detail };
}

/**
 * Every row of a keyset-paged read, a bounded page at a time. The linker
 * needs its input whole, so nothing is cut; only each response is bounded.
 */
export async function readAll<Row>(
  page: (after: string | null) => Promise<Row[]>,
  keyOf: (row: Row) => string,
  size: number,
): Promise<Row[]> {
  const rows: Row[] = [];
  let after: string | null = null;
  for (;;) {
    // Sequential: each page starts after the last row of the one before.
    // eslint-disable-next-line no-await-in-loop
    const next = await page(after);
    rows.push(...next);
    const last = next.at(-1);
    if (next.length < size || last === undefined) return rows;
    after = keyOf(last);
  }
}

/**
 * Every row of a keyset-paged read over these values, read `size` values at
 * a time, each batch whole a page at a time, the batches' rows joined in
 * batch order. A run reaches tens of thousands of keys, events and journeys:
 * bound in one read, its `= any(...)` ran past PostgreSQL's 30 s statement
 * timeout on prod (Agentrail, 27 November 2026).
 */
export async function readAllInBatches<Row>(
  page: (values: readonly string[], after: string | null) => Promise<Row[]>,
  values: readonly string[],
  keyOf: (row: Row) => string,
  size: number,
): Promise<Row[]> {
  const rows: Row[] = [];
  for (let start = 0; start < values.length; start += size) {
    const batch = values.slice(start, start + size);
    // Sequential: a run's reads share one snapshot connection.
    // eslint-disable-next-line no-await-in-loop
    const batchRows = await readAll((after) => page(batch, after), keyOf, size);
    // One row at a time: a batch's rows, all its pages, can outgrow the
    // arguments one call takes.
    for (const row of batchRows) rows.push(row);
  }
  return rows;
}

/**
 * Every member of these journeys, read `size` journeys at a time, each batch
 * whole a page at a time, then in event id order as one read gives them.
 * One read of every journey a run reopens grows with the backlog: on prod in
 * November 2026, 13,000 journeys made PostgreSQL scan the whole journey
 * table, 58 s a page against its 30 s statement timeout, so every attempt
 * of the workspace failed.
 */
export async function readMembersInBatches<
  Row extends { readonly event_id: string },
>(
  page: (journeyIds: readonly string[], after: string | null) => Promise<Row[]>,
  journeyIds: readonly string[],
  size: number,
): Promise<Row[]> {
  const rows = await readAllInBatches(
    page,
    journeyIds,
    (row) => row.event_id,
    size,
  );
  // The stores order event ids by their UTF-8 bytes (`collate "C"`,
  // ClickHouse's String); a source may mint any id, so compare the bytes.
  return rows
    .map((row) => ({ row, key: Buffer.from(row.event_id, 'utf8') }))
    .sort((a, b) => Buffer.compare(a.key, b.key))
    .map(({ row }) => row);
}

/**
 * The earliest pending calls, up to the first gap longer than the window,
 * read oldest first a page at a time and no further than that gap: across
 * it every journey made before it has settled, so the calls after it are
 * linked by a later run, as they would have been had each run come on time.
 * It reads on across pages until the call that brings its new events to
 * `targetEvents`, or its `maxCalls`-th call, and stops before a call that
 * would take it past `maxEvents`, though never before its first call: the
 * calls after are linked by the next run, with the journeys this one stores
 * reopened. No page reads more calls than the stretch still has room for.
 */
async function earliestStretch(
  tx: Executor,
  scope: WorkspaceScope,
  limits: {
    readonly windowMs: number;
    readonly maxEvents: number;
    readonly targetEvents: number;
    readonly maxCalls: number;
  },
  size: number,
  bound: RawCallBound | undefined,
): Promise<PendingCall[]> {
  const stretch: PendingCall[] = [];
  let events = 0;
  let telemetryRecords = 0;
  let after: { receivedAt: Date; id: string } | null = null;
  for (;;) {
    const limit = Math.min(size, limits.maxCalls - stretch.length);
    // Sequential: each page starts after the last call of the one before.
    // eslint-disable-next-line no-await-in-loop
    const page = await findPendingCallsPage(tx, {
      ...scope,
      after,
      limit,
      bound,
    });
    for (const call of page) {
      const last = stretch.at(-1);
      if (
        last !== undefined &&
        (call.received_at.getTime() - last.received_at.getTime() >
          limits.windowMs ||
          events + call.pending_events > limits.maxEvents ||
          telemetryRecords + call.telemetry_records > 50_000)
      )
        return stretch;
      stretch.push(call);
      events += call.pending_events;
      telemetryRecords += call.telemetry_records;
      if (stretch.length === limits.maxCalls || events >= limits.targetEvents)
        return stretch;
    }
    const end = page.at(-1);
    if (page.length < limit || end === undefined) return stretch;
    after = { receivedAt: end.received_at, id: end.id };
  }
}

export function createJourneyLinkingService(deps: {
  readonly database: DatabaseRuntime['db'];
  /**
   * What links: Core's journey linker, or the engine an extension hands
   * in (`ApiExtension.linkingEngine`).
   */
  readonly engine: LinkingEngine;
  readonly rawReader?: RawStoreReader | undefined;
  /** Post-commit settled-journey flush to ClickHouse when configured. */
  readonly settledFlush?:
    | {
        readonly writer: ClickHouseSettledJourneysWriter;
        readonly queueBacklog: QueueBacklogProbe;
        /**
         * What the hot-window prune of a `clickhouse_settled` workspace checks
         * rows against before it deletes them; without it nothing is pruned.
         */
        readonly pruneReader?: SettledPruneReader;
        /** An outage the next flush rides out: the watermark stays. */
        readonly onDeferred: (context: {
          readonly orgId: string;
          readonly workspaceId: string;
          readonly runId: string;
          readonly err: Error;
        }) => void;
        /**
         * Any other failure of the flush, which the committed run survives
         * with the watermark unmoved: it is reported, never thrown.
         */
        readonly onFailed: (context: {
          readonly orgId: string;
          readonly workspaceId: string;
          readonly runId: string;
          readonly err: unknown;
        }) => void;
        readonly onOutcome?: (context: {
          readonly orgId: string;
          readonly workspaceId: string;
          readonly runId: string;
          readonly result: FlushSettledJourneysResult;
        }) => void;
      }
    | undefined;
  readonly observeRawInputComparison?: (
    comparison: LinkingInputComparison,
    runId: string,
    failure: ComparisonFailure | undefined,
  ) => void;
  /** Told of each call skipped: nothing else carries it to anyone. */
  readonly reportFailure: (error: Error) => void;
  /** The commit the API runs, recorded on each run; absent locally. */
  readonly commitSha?: string;
  readonly accessContext?: AccessContextService;
  /** Rows per read in a run's snapshot; smaller only in tests. */
  readonly readPage?: number;
  /** Calls a run starts from (`JOURNEY_LINKING_MAX_CALLS_PER_RUN`). */
  readonly maxCallsPerRun?: number;
  /** New events past which a run takes no further call (`JOURNEY_LINKING_TARGET_EVENTS_PER_RUN`). */
  readonly targetEventsPerRun?: number;
  /** New events one run links at most; smaller only in tests. */
  readonly newEventsPerRun?: number;
  /** Events one run links at most, new and reopened; smaller only in tests. */
  readonly eventsPerRun?: number;
  /** Frames one run reads of a page view at most; smaller only in tests. */
  readonly framesPerPageView?: number;
  /** Frames one run reads in all before it shortens its stretch; smaller only in tests. */
  readonly framesPerRun?: number;
  /** Production defaults bound raw ancestry independently of entry count. */
  readonly telemetrySpansPerTrace?: number;
  readonly telemetrySpansPerRun?: number;
  readonly now?: () => Date;
}): JourneyLinkingService {
  const {
    database: db,
    engine,
    rawReader,
    reportFailure,
    accessContext = accessContextService,
    readPage = READ_PAGE,
    maxCallsPerRun = MAX_CALLS_PER_RUN_DEFAULT,
    targetEventsPerRun = TARGET_EVENTS_PER_RUN_DEFAULT,
    newEventsPerRun = NEW_EVENTS_PER_RUN,
    eventsPerRun = EVENTS_PER_RUN,
    framesPerPageView = FRAMES_PER_PAGE_VIEW,
    framesPerRun = FRAMES_PER_RUN,
    now = () => new Date(),
  } = deps;
  const commitSha = deps.commitSha ?? null;
  const telemetryLimits = {
    perTrace: deps.telemetrySpansPerTrace ?? TELEMETRY_LIMITS.perTrace,
    perRun: deps.telemetrySpansPerRun ?? TELEMETRY_LIMITS.perRun,
  };

  /**
   * The open journeys a whole link reaches without a shared key: those
   * within the inferred layer's reach of one of the new events, and those
   * holding a page view whose frames these calls brought, since the frames
   * say who drove it.
   */
  async function openJourneysBeyondKeys(
    read: ReadContext,
    scope: WorkspaceScope,
    input: {
      readonly settledBefore: Date;
      readonly calls: readonly PendingCall[];
      readonly newEvents: readonly LinkageEvent[];
      readonly reach: ReopenReach;
    },
  ) {
    const { executor: tx, raw, parts } = read;
    const { settledBefore, calls, newEvents, reach } = input;
    const [firstRange, ...moreRanges] = reach.journeys(newEvents);
    const near =
      firstRange === undefined
        ? []
        : await readAll(
            (after) =>
              findOpenJourneyIdsNearPage(tx, {
                ...scope,
                settledBefore,
                ranges: [firstRange, ...moreRanges],
                after,
                limit: readPage,
              }),
            (row) => row.id,
            readPage,
          );
    const framedPages = (
      await readAll(
        (after) =>
          raw.framedPagesOfCalls(scope, {
            calls,
            after,
            limit: readPage,
          }),
        (row) => row.page_event_id,
        readPage,
      )
    ).map((row) => row.page_event_id);
    if (parts !== undefined) parts.framed_pages = framedPages;
    const byFrames = await readAllInBatches(
      (eventIds, after) =>
        findOpenJourneyIdsByEventPage(tx, {
          ...scope,
          settledBefore,
          eventIds,
          after,
          limit: readPage,
        }),
      framedPages,
      (row) => row.id,
      readPage,
    );
    return [...near, ...byFrames];
  }

  /**
   * The signed-in steps near a run's new events and along the held steps
   * those reach, on any address it holds, that it is not reopening, for the
   * crowded-address check alone: each trace that came in on one of those
   * addresses and named someone, its address and its account read together,
   * as no one step holds both. Without them, a shorter reach loses
   * the people who show an address is shared, and two strangers behind it
   * read as one agent. Proofs score no pairs, so nothing reads one there. It
   * stops once it holds more than `room`, which is already past the budget.
   */
  async function readWitnesses(
    raw: RawEventStore,
    scope: WorkspaceScope,
    input: {
      readonly proofsOnly: boolean;
      readonly settledBefore: Date;
      readonly newEvents: readonly LinkageEvent[];
      readonly heldEvents: readonly LinkageEvent[];
      readonly reach: ReopenReach;
      readonly reopenedJourneyIds: readonly string[];
      readonly room: number;
    },
  ): Promise<LinkageEvent[]> {
    const { proofsOnly, settledBefore, newEvents, reach } = input;
    if (proofsOnly) return [];
    const [firstRange, ...moreRanges] = reach.witnesses(
      newEvents,
      input.heldEvents,
    );
    if (firstRange === undefined) return [];
    const addresses = [
      ...new Set(
        input.heldEvents.flatMap((event) => clientAddress(event) ?? []),
      ),
    ];
    const witnesses: LinkageEvent[] = [];
    let after: string | null = null;
    for (;;) {
      // Sequential: each page starts after the last row of the one before.
      // eslint-disable-next-line no-await-in-loop
      const page = await raw.witnessSteps(scope, {
        settledBefore,
        ranges: [firstRange, ...moreRanges],
        addresses,
        reopenedJourneyIds: input.reopenedJourneyIds,
        after,
        limit: readPage,
      });
      witnesses.push(...page.map((row) => linkageEventSchema.parse(row.event)));
      const last = page.at(-1);
      if (
        page.length < readPage ||
        last === undefined ||
        witnesses.length > input.room
      )
        return witnesses;
      after = last.event_id;
    }
  }

  /** The stored members of these journeys, with their events. */
  function readMembers(
    raw: RawEventStore,
    scope: WorkspaceScope,
    journeyIds: readonly string[],
  ) {
    return readMembersInBatches(
      (batch, after) =>
        raw.memberEvents(scope, {
          journeyIds: batch,
          after,
          limit: readPage,
        }),
      journeyIds,
      readPage,
    );
  }

  /** Read the calls' events and discard copies of members already linked. */
  async function readNewEvents(
    read: ReadContext,
    scope: WorkspaceScope,
    segment: readonly PendingCall[],
  ) {
    const { executor: tx, raw, checkCalls } = read;
    // A call may still have telemetry work after its events were linked.
    const calls = segment.filter((call) => call.linked_run_id === null);
    // A run of telemetry work alone has no events to read.
    if (calls.length === 0) return [];
    const newRows = await readAll(
      (after) =>
        raw.eventsOfCalls(scope, {
          calls,
          after,
          limit: readPage,
        }),
      (row) => row.event_id,
      readPage,
    );
    const alreadyLinked = new Set<string>();
    if (checkCalls) {
      for (let at = 0; at < newRows.length; at += READ_PAGE) {
        // eslint-disable-next-line no-await-in-loop -- bound the member lookups to one page of ids
        const rows = await findLinkedEventIds(
          tx,
          scope,
          newRows.slice(at, at + READ_PAGE).map((row) => row.event_id),
        );
        for (const row of rows) alreadyLinked.add(row.event_id);
      }
    }
    return newRows
      .filter((row) => !alreadyLinked.has(row.event_id))
      .map((row) => linkageEventSchema.parse(row.event));
  }

  async function readReachableJourneys(
    read: ReadContext,
    scope: WorkspaceScope,
    input: {
      readonly settledBefore: Date;
      readonly calls: readonly PendingCall[];
      readonly newEvents: readonly LinkageEvent[];
      readonly reach: ReopenReach;
      readonly proofsOnly: boolean;
      readonly selected: ReturnType<typeof selectTelemetryWork>;
    },
  ) {
    const { settledBefore, newEvents, proofsOnly, selected } = input;
    // The open journeys the new events could join through a proof: by a
    // key they share.
    const keySha256s = [
      ...new Set([
        ...newEvents.flatMap(joinKeysOf),
        ...selected.work
          .filter((group) => group.trace_id !== '')
          .map((group) => `trace:${group.trace_id}`),
      ]),
    ].map(joinKeySha256);
    // Calls that brought frames alone reach nothing by key. A journey two
    // batches of keys reach is reopened once, below.
    const byKey = await readAllInBatches(
      (batch, after) =>
        findOpenJourneyIdsByKeyPage(read.executor, {
          ...scope,
          settledBefore,
          keySha256s: batch,
          after,
          limit: readPage,
        }),
      keySha256s,
      (row) => row.id,
      readPage,
    );
    // Proofs stop there: rebuilt without the inferred layer, a journey
    // reached any other way would lose what that layer joined in it.
    const beyondKeys = proofsOnly
      ? []
      : await openJourneysBeyondKeys(read, scope, input);
    return [...new Set([...byKey, ...beyondKeys].map((row) => row.id))];
  }

  async function readPendingInputs(
    read: ReadContext,
    scope: WorkspaceScope,
    segment: readonly PendingCall[],
  ) {
    const { executor: tx, raw, checkCalls, parts } = read;
    const callIds = segment.map((call) => call.id);
    if (checkCalls) await verifyCallCounts(raw, scope, segment);
    const work = await findPendingTelemetryWork(tx, scope, callIds);
    const counts = await raw.countTelemetrySpans(scope, [
      ...new Set(work.map((group) => group.trace_id)),
    ]);
    if (parts !== undefined) parts.span_counts = [...counts];
    const selected = selectTelemetryWork(work, counts, telemetryLimits);
    const unique = await timed(read.phases, 'readNewEventsMs', () =>
      readNewEvents(read, scope, segment),
    );
    // Counts were checked before the store kept the first copy across calls.
    const duplicatesDropped = checkCalls
      ? segment.reduce((sum, call) => sum + call.pending_events, 0) -
        unique.length
      : 0;
    const newEvents = read.dropCrawlers
      ? unique.filter((event) => rawCrawlerOf(event) === '')
      : unique;
    const crawlerEvents = unique.length - newEvents.length;
    if (parts !== undefined) parts.new_events = newEvents;
    return {
      callIds,
      work,
      selected,
      newEvents,
      duplicatesDropped,
      crawlerEvents,
    };
  }

  /**
   * A stretch of pending calls, the journeys they can reopen and their
   * members, and the batches of frames the run would read. The frames
   * themselves are read only after the stretch fits the run's budget.
   */
  async function readStretch(
    read: ReadContext,
    scope: WorkspaceScope,
    segment: readonly [PendingCall, ...PendingCall[]],
    windowMs: number,
    reach: ReopenReach,
    proofsOnly: boolean,
  ) {
    const { executor: tx, raw, parts } = read;
    const [first] = segment;
    const {
      callIds,
      work,
      selected,
      newEvents,
      duplicatesDropped,
      crawlerEvents,
    } = await readPendingInputs(read, scope, segment);
    // A journey settles by what arrived, even if the job runs much later.
    const settledBefore = new Date(first.received_at.getTime() - windowMs);
    // Only a whole link reaches the page view of a call that brought frames alone.
    if (proofsOnly && newEvents.length === 0 && work.length === 0)
      return {
        kind: 'past-budget',
        callIds,
        detail: 'The call brought only frames, which only a whole link reads.',
      } as const;
    const reachable = await timed(read.phases, 'readReachableMs', () =>
      readReachableJourneys(read, scope, {
        settledBefore,
        calls: segment,
        newEvents,
        reach,
        proofsOnly,
        selected,
      }),
    );
    // What the run would link, counted from the journeys' own counts
    // before any of their events is read.
    const reachableEvents =
      reachable.length === 0
        ? 0
        : await sumJourneyEvents(tx, { ...scope, journeyIds: reachable });
    // A call on proofs alone that a journey too long to reopen shares a
    // session with links on its own, as a journey of its own: its session
    // would otherwise skip every call until the journey settled.
    const standsAlone =
      proofsOnly && newEvents.length + reachableEvents > eventsPerRun;
    const openJourneyIds = standsAlone ? [] : reachable;
    if (parts !== undefined) parts.reopened_journey_ids = openJourneyIds;
    const reopenedEvents = standsAlone ? 0 : reachableEvents;
    const held = {
      callIds,
      newEvents: newEvents.length,
      reopenedJourneys: openJourneyIds.length,
      reopenedEvents,
      witnesses: 0,
    };
    if (newEvents.length + reopenedEvents > eventsPerRun)
      return {
        kind: 'past-budget',
        callIds,
        detail: tooManyEventsDetail(held, eventsPerRun),
      } as const;
    const members = await timed(read.phases, 'readMembersMs', () =>
      readMembers(raw, scope, openJourneyIds),
    );
    const memberEvents = members.map((row) =>
      linkageEventSchema.parse(row.event),
    );
    if (parts !== undefined) parts.member_events = members;
    const events = [...newEvents, ...memberEvents];
    const witnesses = await readWitnesses(raw, scope, {
      proofsOnly,
      settledBefore,
      newEvents,
      heldEvents: events,
      reach,
      reopenedJourneyIds: openJourneyIds,
      room: eventsPerRun - events.length,
    });
    if (parts !== undefined) parts.witnesses = witnesses;
    if (events.length + witnesses.length > eventsPerRun)
      return {
        kind: 'past-budget',
        callIds,
        detail: tooManyEventsDetail(
          { ...held, witnesses: witnesses.length },
          eventsPerRun,
        ),
      } as const;
    // The batches of every page view the run links, by the page view: what
    // is known of them before their frames are read.
    const pageViews = engine.pageViewsOf(events);
    const batches =
      pageViews.length === 0
        ? []
        : await readAll(
            (after) =>
              raw.frameBatchFacts(scope, {
                pageEventIds: pageViews,
                after,
                limit: readPage,
              }),
            (row) => row.batch_id,
            readPage,
          );
    if (parts !== undefined) parts.frame_batch_facts = batches;
    return {
      kind: 'fits',
      duplicatesDropped,
      crawlerEvents,
      selected,
      callIds,
      settledBefore,
      newEvents,
      openJourneyIds,
      members,
      memberEvents,
      witnesses,
      pageViews: pageViews.length,
      chosen: chooseFrameBatches(
        batches,
        framesPerPageView,
        engine.handoffCutsOf(
          events,
          new Set(batches.map((batch) => batch.page_event_id)),
        ),
      ),
    } as const;
  }

  /**
   * A stretch a run can take: while a stretch's events, new, reopened or read
   * beside them, pass `eventsPerRun`, or the frames it would read pass `framesPerRun`, it
   * is read again at half its calls, down to one. One call still past either
   * is `past-budget`, before the worker runs. The calls a stretch leaves are
   * the next run's. Null when no call is pending.
   */
  async function fittingStretch(
    read: ReadContext,
    scope: WorkspaceScope,
    windowMs: number,
    reach: ReopenReach,
    attempt: ReadAttempt,
    bound: RawCallBound | undefined,
  ) {
    let maxCalls = attempt.kind === 'whole' ? attempt.maxCalls : 1;
    for (;;) {
      /* eslint-disable no-await-in-loop -- each attempt reads a shorter stretch */
      const segment =
        attempt.kind === 'whole'
          ? await earliestStretch(
              read.executor,
              scope,
              {
                windowMs,
                maxCalls,
                maxEvents: newEventsPerRun,
                targetEvents: targetEventsPerRun,
              },
              readPage,
              bound,
            )
          : await findPendingCall(read.executor, {
              ...scope,
              callId: attempt.callId,
              bound,
            });
      const [first, ...rest] = segment;
      if (first === undefined) return null;
      const calls = [first, ...rest] as const;
      const stretch = await readStretch(
        read,
        scope,
        calls,
        windowMs,
        reach,
        attempt.kind === 'proofs-only',
      );
      /* eslint-enable no-await-in-loop */
      if (stretch.kind === 'fits' && stretch.chosen.frames <= framesPerRun)
        return { ...stretch, calls } as const;
      if (stretch.callIds.length <= 1)
        return stretch.kind === 'fits'
          ? ({
              kind: 'past-budget',
              callIds: stretch.callIds,
              detail: tooManyFramesDetail(stretch, framesPerRun),
            } as const)
          : stretch;
      maxCalls = Math.ceil(stretch.callIds.length / 2);
    }
  }

  async function finishRead(
    read: ReadContext,
    scope: WorkspaceScope,
    stretch: Extract<Awaited<ReturnType<typeof readStretch>>, { kind: 'fits' }>,
    since: Date,
  ) {
    const { raw, parts } = read;
    const telemetry = await readTelemetry(
      scope,
      [...stretch.newEvents, ...stretch.memberEvents],
      stretch.memberEvents,
      stretch.selected,
      telemetryLimits,
      stretch.settledBefore,
      raw,
    );
    if (parts !== undefined) {
      parts.span_counts = [
        parts.span_counts ?? [],
        [...telemetry.traceSpanCounts],
      ];
      parts.spans = telemetry.spans;
      parts.log_summaries = telemetry.logs;
    }
    if (
      stretch.memberEvents.some(
        (event) =>
          event.span !== null &&
          telemetry.deferredTraceIds.has(event.span.traceId),
      )
    )
      return {
        kind: 'past-budget',
        callIds: stretch.callIds,
        detail: tooManySpansDetail(stretch, telemetryLimits.perRun),
      } as const;
    const { batchIds } = stretch.chosen;
    const frames =
      batchIds.length === 0
        ? []
        : await readAll(
            (after) =>
              raw.framesOfBatches(scope, { batchIds, after, limit: readPage }),
            (row) => row.batch_id,
            readPage,
          );
    const recentEvents = await raw.eventCountsBySurfaceSince(scope, since);
    if (parts !== undefined) {
      parts.frames = frames;
      parts.coverage_counts = recentEvents;
    }
    return { kind: 'read', frames, telemetry, recentEvents } as const;
  }

  async function readSnapshot(
    tx: Executor,
    scope: WorkspaceScope,
    linking: LinkingSettings,
    startedAt: Date,
    attempt: ReadAttempt,
    phases: PhaseClock,
  ) {
    const { windowMinutes, streamLayer, mode, queueEnteredAt } = linking;
    const windowMs = windowMinutes * MINUTE_MS;
    const checkCalls = readsClickHouse(mode);
    const parts: LinkingInputs | undefined = mode === 'dual' ? {} : undefined;
    const bound =
      mode === 'postgres' ? null : await newestRawCall(tx, scope, checkCalls);
    const pgSnapshot = mode === 'dual' ? await readPgSnapshot(tx) : null;
    const raw = rawStoreFor(mode, tx, {
      reader: rawReader,
      bound,
      sequential: true,
    });
    const latestRunId = await findLatestRunId(tx, scope);
    const read: ReadContext = {
      executor: tx,
      raw,
      phases,
      checkCalls,
      dropCrawlers: mode === 'clickhouse',
      ...(parts === undefined ? {} : { parts }),
    };
    const reach = engine.reach({ streamLayer });
    const stretch =
      checkCalls && bound === null
        ? null
        : await fittingStretch(
            read,
            scope,
            windowMs,
            reach,
            attempt,
            checkCalls ? (bound ?? undefined) : undefined,
          );
    if (stretch === null)
      return {
        kind: attempt.kind === 'whole' ? 'up-to-date' : 'call-gone',
      } as const;
    if (stretch.kind === 'past-budget') return stretch;
    const since = new Date(startedAt.getTime() - windowMs);
    const finished = await finishRead(read, scope, stretch, since);
    if (finished.kind === 'past-budget') return finished;
    return {
      ...stretch,
      ...finished,
      mode,
      bound,
      pgSnapshot,
      queueEnteredAt,
      coverageSince: since,
      windowMinutes,
      streamLayer,
      latestRunId,
      parts,
      liveSources: await countLiveSourcesBySurface(tx, scope),
    } as const;
  }

  /**
   * PostgreSQL uses a repeatable-read snapshot. ClickHouse pins its reads
   * to the newest stored call and rechecks the derived state under the run
   * lock, without holding a PostgreSQL connection during network I/O.
   */
  async function snapshot(
    scope: WorkspaceScope,
    startedAt: Date,
    attempt: ReadAttempt,
    phases: PhaseClock,
  ) {
    const linking = await findLiveWorkspaceLinking(db, scope);
    if (linking === null) return { kind: 'workspace-gone' } as const;
    if (readsClickHouse(linking.mode))
      return readSnapshot(db, scope, linking, startedAt, attempt, phases);
    return db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute(async (tx) => {
        const current = await findLiveWorkspaceLinking(tx, scope);
        if (current === null) return { kind: 'workspace-gone' } as const;
        if (readsClickHouse(current.mode))
          throw new LinkingSupersededError(
            "The workspace's raw pipeline mode changed while this run began.",
          );
        return readSnapshot(tx, scope, current, startedAt, attempt, phases);
      });
  }

  async function compareSnapshot(
    scope: WorkspaceScope,
    attempt: ReadAttempt,
    read: Extract<Awaited<ReturnType<typeof snapshot>>, { kind: 'read' }>,
  ) {
    const {
      bound,
      pgSnapshot,
      parts: expected,
      coverageSince,
      queueEnteredAt,
    } = read;
    if (expected === undefined || bound === null || pgSnapshot === null)
      return undefined;
    const [firstCall] = read.calls;
    let earliestMs = Math.min(
      coverageSince.getTime(),
      firstCall.received_at.getTime(),
    );
    for (const event of read.memberEvents)
      earliestMs = Math.min(earliestMs, event.observedAt);
    for (const event of read.witnesses)
      earliestMs = Math.min(earliestMs, event.observedAt);
    for (const span of read.telemetry.spans)
      earliestMs = Math.min(earliestMs, span.receivedAt);
    for (const log of read.telemetry.logs)
      earliestMs = Math.min(earliestMs, log.latestReceivedAt);
    // Pre-entry days are verified during archive backfill, outside this wait.
    const from = new Date(
      Math.max(earliestMs, queueEnteredAt?.getTime() ?? earliestMs),
    );
    return compareLinkingInputs({
      db,
      scope,
      from,
      bound,
      pgSnapshot,
      expected,
      read: async () => {
        const parts: LinkingInputs = {};
        const raw = rawStoreFor('clickhouse_reads', db, {
          reader: rawReader,
          bound,
          sequential: true,
        });
        const context: ReadContext = {
          executor: db,
          raw,
          parts,
          // The comparison's reads are its own, not the run's phases.
          phases: phaseClock(),
          checkCalls: false,
          // The comparison runs in `dual`, which links crawler visits.
          dropCrawlers: false,
        };
        const windowMs = read.windowMinutes * MINUTE_MS;
        const stretch = await readStretch(
          context,
          scope,
          read.calls,
          windowMs,
          engine.reach({ streamLayer: read.streamLayer }),
          attempt.kind === 'proofs-only',
        );
        if (
          stretch.kind === 'past-budget' ||
          stretch.chosen.frames > framesPerRun
        )
          return { parts, finished: false };
        const result = await finishRead(context, scope, stretch, coverageSince);
        return { parts, finished: result.kind === 'read' };
      },
    });
  }

  /**
   * Stores a run that marks one call linked and joins nothing, so the calls
   * behind it can be linked, and reports what it lost. It names its call, so
   * it can never skip one that was not refused; a call some other run linked
   * meanwhile leaves nothing to do. The report follows the commit: a step
   * that is repeated finds the call no longer pending and reports nothing.
   */
  async function skipCall(
    scope: WorkspaceScope,
    attempt: Extract<LinkAttempt, { readonly kind: 'skip' }>,
    startedAt: Date,
    started: number,
  ): Promise<LinkOutcome> {
    // The events coverage counts are read before the write transaction, so
    // no long read runs while it holds the run lock. The
    // window is read again under the lock below; a window changed in between
    // would leave the counts over another window than the run records, so
    // the retry counts again.
    const before = await findLiveWorkspaceLinking(db, scope);
    if (before === null) return { kind: 'workspace-gone' };
    const bound = readsClickHouse(before.mode)
      ? await newestRawCall(db, scope, true)
      : null;
    const recentEvents = await rawStoreFor(before.mode, db, {
      reader: rawReader,
      bound,
      sequential: true,
    }).eventCountsBySurfaceSince(
      scope,
      new Date(startedAt.getTime() - before.windowMinutes * MINUTE_MS),
    );
    const writing = performance.now();
    const stored = await db.transaction().execute(async (tx) => {
      await lockRunWrites(tx, scope);
      if (!(await accessContext.shareLiveWorkspace(tx, scope)))
        return { kind: 'workspace-gone' } as const;
      const linking = await findLiveWorkspaceLinking(tx, scope);
      if (linking === null) return { kind: 'workspace-gone' } as const;
      const { windowMinutes } = linking;
      if (
        windowMinutes !== before.windowMinutes ||
        linking.mode !== before.mode
      )
        throw new LinkingSupersededError(
          "The workspace's linking window or raw pipeline mode changed while this run counted its events.",
        );
      const [call] = await findPendingCall(tx, {
        ...scope,
        callId: attempt.callId,
      });
      if (call === undefined) return { kind: 'call-gone' } as const;
      const windowMs = windowMinutes * MINUTE_MS;
      const quality = engine.emptyQuality(scope.workspaceId);
      const run = await insertRun(tx, {
        ...scope,
        startedAt,
        finishedAt: now(),
        windowMinutes,
        settledBefore: new Date(call.received_at.getTime() - windowMs),
        events: 0,
        newEvents: 0,
        reopenedJourneys: 0,
        journeys: 0,
        config: engine.config,
        model: null,
        commitSha,
        inference: null,
        quality,
        telemetry: { schemaVersion: 1, logs: [], diagnostics: [] },
        refusal: attempt.refusal,
      });
      await markCallsLinked(tx, {
        ...scope,
        callIds: [call.id],
        runId: run.id,
      });
      const work = await findPendingTelemetryWork(tx, scope, [call.id]);
      await markTelemetryWorkLinked(tx, scope, work, run.id);
      await insertCoverage(
        tx,
        coverageOf(
          await countLiveSourcesBySurface(tx, scope),
          new Map<JourneySurface, number>(
            recentEvents.map((row) => [row.surface, Number(row.events)]),
          ),
        ).map((surface) => ({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          run_id: run.id,
          ...surface,
        })),
      );
      return {
        kind: 'skipped',
        runId: run.id,
        refusal: attempt.refusal,
        hasMoreCalls: await hasPendingCalls(tx, scope),
        accepted: call.pending_events,
        frameBatches: call.linked_run_id === null ? call.frame_batches : 0,
        telemetryRecords: work.reduce((sum, row) => sum + row.records, 0),
      } as const;
    });
    const timings = elapsed(started, writing);
    if (stored.kind !== 'skipped') return stored;
    reportFailure(
      new JourneyLinkRefusedError(
        `Linking skipped a call, so its ${counted(stored.accepted, 'event', 'events')}, ${counted(stored.frameBatches, 'frame batch', 'frame batches')} and ${counted(stored.telemetryRecords, 'telemetry record', 'telemetry records')} join no journey: the linker refused it (${attempt.refusal}): ${attempt.detail}`,
      ),
    );
    return {
      kind: 'skipped',
      runId: stored.runId,
      refusal: stored.refusal,
      hasMoreCalls: stored.hasMoreCalls,
      ...timings,
    };
  }

  return {
    async link(scope, attempt = { kind: 'whole', maxCalls: maxCallsPerRun }) {
      const startedAt = now();
      const started = performance.now();
      if (attempt.kind === 'skip')
        return skipCall(scope, attempt, startedAt, started);
      const phases = phaseClock();
      const read = await snapshot(scope, startedAt, attempt, phases);
      const fallBack = (
        callIds: readonly string[],
        refusal: LinkRefusal,
        detail: string,
      ) =>
        ({
          kind: 'fall-back',
          next: nextAttempt(attempt, callIds, refusal, detail),
          refusal,
          detail,
          ...phasesOf(phases),
        }) as const;
      if (read.kind === 'past-budget')
        return fallBack(read.callIds, 'too-large', read.detail);
      if (read.kind !== 'read') return read;

      const previous = new Map<string, Placement>(
        read.members.map((row) => [
          row.event_id,
          { journeyId: row.journey_id, state: row.state },
        ]),
      );
      const baseEvents: LinkageEvent[] = [
        ...read.newEvents,
        ...read.memberEvents,
      ];
      const hasTelemetry =
        read.telemetry.spans.length > 0 ||
        read.telemetry.logs.length > 0 ||
        read.telemetry.oversizedTraceIds.size > 0 ||
        read.telemetry.deferredTraceIds.size > 0;
      const projection = hasTelemetry
        ? projectTelemetry({
            events: baseEvents,
            ...read.telemetry,
          })
        : {
            schemaVersion: 1 as const,
            events: baseEvents,
            logs: [],
            diagnostics: [],
          };
      const events = projection.events;
      const baseById = new Map(baseEvents.map((event) => [event.id, event]));
      const baseEventOf = (eventId: string) => {
        const base = baseById.get(eventId);
        if (base === undefined)
          throw new InvariantViolationError(
            'A linked journey names no base event.',
          );
        return base;
      };
      // Outside any transaction, and on a thread of its own: linking, and
      // reading who drove each page view from its frames, which takes as
      // long as the window needs. Meanwhile, the reopened journeys as
      // stored, which the write compares what it links against: any change
      // after this read is caught under the run lock, by a run stored since
      // (`findLatestRunId`) or by a row's version (`findStaleJourneys`).
      // The read is translated here: when both fail, its error travels inside
      // the joint failure, where the job's own translation does not look.
      const [outcome, reopened] = await linkBesideRead(
        timed(phases, 'linkWorkerMs', () =>
          engine.link({
            tenant: scope.workspaceId,
            events,
            witnesses: read.witnesses,
            layer: attempt.kind === 'whole' ? 'inference' : 'proofs',
            streamLayer: read.streamLayer,
            frames: read.frames.map((batch) => ({
              page: batch.page_event_id,
              frames: batch.frames,
            })),
          }),
        ),
        timed(phases, 'readSnapshotsMs', () =>
          withDatabaseErrorTranslation(() =>
            readJourneySnapshots(db, scope, read.openJourneyIds, readPage),
          ),
        ),
      );
      if (outcome.kind === 'refused')
        return fallBack(read.callIds, outcome.refusal, outcome.detail);
      const { linkage } = outcome;
      const drivers = new Map<string, StepDriver>(
        outcome.drivers.map((read) => [
          read.eventId,
          { kind: read.driver, rule: read.rule, p: read.p },
        ]),
      );
      const { journeys, placements } = journeysOf(linkage, events, drivers);
      const eventById = new Map(events.map((event) => [event.id, event]));
      const behaviours = new Map(
        outcome.behaviours.map((read) => [read.journeyId, read]),
      );
      const projections = telemetryByJourney(
        projection,
        baseEvents,
        placements,
      );
      // Before the transaction: each journey's rows, all but the run's id.
      const journeyRows = journeys.map((journey) => {
        const telemetry = projections.get(journey.id);
        if (telemetry === undefined)
          throw new InvariantViolationError(
            'A linked journey has no telemetry projection.',
          );
        const read = behaviours.get(journey.id);
        const summary = summaryOf(journey.detail, eventById, read, engine);
        // From the events capture stored, before telemetry projection moved
        // any of their receive times.
        const memberFacts = noMemberFacts();
        for (const member of journey.detail.journey.events)
          addMember(memberFacts, baseEventOf(member.eventId));
        const rawFacts = rawFactsOf(
          baseEventOf(summary.entryEventId),
          memberFacts,
        );
        if (rawFacts === null)
          throw new InvariantViolationError('A linked journey holds no event.');
        const { actor } = summary.identity;
        const behaviour = storedBehaviourOf(
          summary.read,
          actor,
          summary.proven,
        );
        const detail = {
          ...journey.detail,
          behaviour,
          identity: storedIdentityOf(summary.identity),
          ...(hasTelemetry ? { telemetry } : {}),
        };
        return {
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          id: journey.id,
          anchor_event_id: journey.anchorEventId,
          anchor_basis: journey.anchorBasis,
          entry_event_id: summary.entryEventId,
          actor_kind: actor.kind,
          actor_name: actor.name,
          actor_basis: actor.basis,
          actor_signed_in: actor.signedIn,
          // The harness the journey's page shows: the two read one result.
          actor_harness: listHarnessOf(summary.identity),
          actor_model: summary.identity.model?.name ?? null,
          events: journey.events,
          proven: journey.proven,
          inferred: journey.inferred,
          ambiguous: journey.ambiguous,
          start_ms: journey.startMs,
          end_ms: journey.endMs,
          last_received_at: journey.lastReceivedAt,
          surfaces: [...journey.surfaces],
          detail: JSON.stringify(detail),
          diagnostic_only: rawFacts.diagnosticOnly,
          first_received_at: rawFacts.firstReceivedAt,
        };
      });
      const keyRows = journeys.flatMap((journey) =>
        [
          ...new Set(
            journey.detail.journey.events.flatMap((member) =>
              joinKeysOf(baseEventOf(member.eventId)),
            ),
          ),
        ].map((key) => ({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          journey_id: journey.id,
          key_sha256: joinKeySha256(key),
        })),
      );
      const memberRows = [...placements].map(([eventId, placement]) => ({
        org_id: scope.orgId,
        workspace_id: scope.workspaceId,
        event_id: eventId,
        journey_id: placement.journeyId,
        state: placement.state,
      }));
      // What the write deletes and inserts: only the reopened journeys this
      // run changed. Revisions still compare every placement before and after.
      const next = { journeyRows, keyRows, memberRows };
      const snapshots = journeySnapshotsOf(
        reopened.journeys,
        reopened.keys,
        read.members,
      );
      const diff = diffReopenedJourneys({
        reopenedJourneyIds: read.openJourneyIds,
        previous: snapshots,
        next,
      });
      const unchangedVersions = diff.unchangedJourneyIds.map((id) => {
        const snapshot = snapshots.get(id);
        if (snapshot === undefined)
          throw new InvariantViolationError(
            'A journey left as stored was never read.',
          );
        return { id, version: snapshot.version };
      });
      const revisions = revisionsOf(previous, placements);
      const coverage = coverageOf(
        read.liveSources,
        new Map<JourneySurface, number>(
          read.recentEvents.map((row) => [row.surface, Number(row.events)]),
        ),
      );

      const { comparison, failure } =
        (await compareSnapshot(scope, attempt, read)) ?? {};
      const writing = performance.now();
      const stored = await db.transaction().execute(async (tx) => {
        // The run's own lock first, so two writes never interleave and one
        // waiting on the other holds no row lock meanwhile.
        await lockRunWrites(tx, scope);
        // Shared, as the collector takes it: its calls keep landing while a
        // run writes, and a deletion or a status change waits for the commit.
        if (!(await accessContext.shareLiveWorkspace(tx, scope)))
          return { kind: 'workspace-gone' } as const;
        if ((await findLatestRunId(tx, scope)) !== read.latestRunId)
          throw new LinkingSupersededError(
            "Another run stored this workspace's journeys while this one was linking them.",
          );
        const current = await findLiveWorkspaceLinking(tx, scope);
        if (current === null) return { kind: 'workspace-gone' } as const;
        if (
          current.mode !== read.mode ||
          (readsClickHouse(read.mode) &&
            (current.windowMinutes !== read.windowMinutes ||
              current.streamLayer !== read.streamLayer))
        )
          throw new LinkingSupersededError(
            "The workspace's linking settings changed while this run was reading.",
          );
        const run = await insertRun(tx, {
          ...scope,
          startedAt,
          finishedAt: now(),
          windowMinutes: read.windowMinutes,
          settledBefore: read.settledBefore,
          events: events.length,
          newEvents: read.newEvents.length,
          reopenedJourneys: read.openJourneyIds.length,
          journeys: journeys.length,
          config: linkage.run.config,
          model: linkage.inference?.model ?? null,
          commitSha,
          inference: linkage.inference,
          quality: linkage.quality,
          telemetry: {
            schemaVersion: projection.schemaVersion,
            logs: projection.logs,
            diagnostics: projection.diagnostics,
            ...(readsClickHouse(read.mode)
              ? { duplicates_dropped: read.duplicatesDropped }
              : {}),
            ...(read.mode === 'clickhouse'
              ? { crawler_events: read.crawlerEvents }
              : {}),
            ...(comparison === undefined
              ? {}
              : { raw_input_comparison: comparison }),
          },
          refusal: null,
        });
        if (comparison?.outcome === 'differed')
          await recordLinkingInputDifference(tx, scope, {
            runId: run.id,
            startedAt,
            checkedAt: now(),
            difference: comparison,
          });
        await markCallsLinked(tx, {
          ...scope,
          callIds: read.callIds,
          runId: run.id,
        });
        await markTelemetryWorkLinked(
          tx,
          scope,
          read.telemetry.completedWork,
          run.id,
        );
        // A journey an operator's relabel or read removal changed since it
        // was read is replaced, as a full write would have replaced it.
        const writes = replacingStale(
          diff,
          new Set(await findStaleJourneys(tx, scope, unchangedVersions)),
          { reopenedJourneyIds: read.openJourneyIds, next },
        );
        if (writes.deleteJourneyIds.length > 0)
          await deleteJourneys(tx, {
            ...scope,
            journeyIds: writes.deleteJourneyIds,
          });
        await insertJourneys(
          tx,
          writes.insertJourneyRows.map((row) => ({ ...row, run_id: run.id })),
        );
        await insertJourneyKeys(tx, writes.insertKeyRows);
        await insertMembers(tx, writes.insertMemberRows);
        await insertCoverage(
          tx,
          coverage.map((surface) => ({
            org_id: scope.orgId,
            workspace_id: scope.workspaceId,
            run_id: run.id,
            ...surface,
          })),
        );
        await insertRevisions(
          tx,
          revisions.map((revision) => ({
            org_id: scope.orgId,
            workspace_id: scope.workspaceId,
            run_id: run.id,
            kind: revision.kind,
            journey_id: revision.journeyId,
            related_journey_ids: [...revision.relatedJourneyIds],
            events: revision.events,
          })),
        );
        return {
          kind: 'linked',
          runId: run.id,
          events: events.length,
          newEvents: read.newEvents.length,
          journeys: journeys.length,
          unchangedJourneys: writes.unchangedJourneyIds.length,
          deletedJourneys: writes.deleteJourneyIds.length,
          insertedJourneys: writes.insertJourneyRows.length,
          hasMoreCalls: await hasPendingCalls(tx, scope),
          journeyStorageMode: current.journeyStorageMode,
        } as const;
      });
      const timings = elapsed(started, writing);
      if (stored.kind !== 'linked') return stored;
      const { journeyStorageMode, ...linked } = stored;
      if (comparison !== undefined)
        deps.observeRawInputComparison?.(comparison, linked.runId, failure);
      if (
        deps.settledFlush !== undefined &&
        journeyStorageMode !== 'postgres'
      ) {
        const { settledFlush } = deps;
        const context = {
          orgId: scope.orgId,
          workspaceId: scope.workspaceId,
          runId: linked.runId,
        };
        await flushSettledJourneysAfterCommit({
          db,
          writer: settledFlush.writer,
          queueBacklog: settledFlush.queueBacklog,
          ...(settledFlush.pruneReader === undefined
            ? {}
            : { prune: { reader: settledFlush.pruneReader } }),
          scope,
          run: {
            id: linked.runId,
            startedAt,
            settledBefore: read.settledBefore,
          },
          now,
          accessContext,
          onOutcome: (result) =>
            settledFlush.onOutcome?.({ ...context, result }),
          onDeferred: (err) => {
            settledFlush.onDeferred({ ...context, err });
          },
          onFailed: (err) => {
            settledFlush.onFailed({ ...context, err });
          },
        });
      }
      return { ...linked, ...timings, ...phasesOf(phases) };
    },

    async pendingWorkspaces(page) {
      return findWorkspacesWithPendingCalls(db, page);
    },

    async workspacesStalledSince(scopes, since) {
      const key = (scope: WorkspaceScope) =>
        `${scope.orgId}:${scope.workspaceId}`;
      const linked = new Set(
        (await findWorkspacesLinkedSince(db, scopes, since)).map(key),
      );
      const stalled: WorkspaceScope[] = [];
      // Only those with no run since reach these reads, each stopping at
      // its first row, one workspace after another.
      for (const scope of scopes.filter((each) => !linked.has(key(each)))) {
        /* eslint-disable no-await-in-loop -- one workspace's bounded reads at a time */
        const linking = await findLiveWorkspaceLinking(db, scope);
        if (
          linking !== null &&
          (await hasWorkReceivedBy(db, scope, {
            receivedBy: since,
            storedOnly: readsClickHouse(linking.mode),
          }))
        )
          stalled.push(scope);
        /* eslint-enable no-await-in-loop */
      }
      return stalled;
    },
  };
}
