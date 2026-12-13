import { ConfigurationError } from '../errors/configuration-error.js';
import type { NormalizedJourneyFilters } from '@agentrail/contracts';
import type {
  JourneyActorBasis,
  JourneyActorKind,
  JourneyAnchorBasis,
  JourneyMemberState,
  JourneyRevisionKind,
  JourneySurface,
} from '@agentrail/db';
import type { HiddenJourneyWindow } from '../domain/hidden-journey-windows.js';
import type { WorkspaceScope } from './raw-event-store.js';
import type { RawClickHouseClient, RawStoreReader } from './raw-clickhouse.js';
export interface SettledJourneyRow {
  readonly org_id: string;
  readonly workspace_id: string;
  readonly id: string;
  readonly run_id: string;
  readonly settled_run_seq: number;
  readonly anchor_event_id: string;
  readonly anchor_basis: JourneyAnchorBasis;
  readonly entry_event_id: string;
  readonly actor_kind: JourneyActorKind;
  readonly actor_name: string | null;
  readonly actor_basis: JourneyActorBasis | null;
  readonly actor_signed_in: boolean;
  readonly actor_harness: string | null;
  readonly actor_model: string | null;
  readonly operator: string | null;
  readonly events: number;
  readonly proven: number;
  readonly inferred: number;
  readonly ambiguous: number;
  readonly start_ms: number;
  readonly end_ms: number;
  readonly first_received_at: Date | null;
  readonly last_received_at: Date;
  readonly surfaces: readonly JourneySurface[];
  readonly diagnostic_only: boolean;
  readonly detail: string;
}
export interface SettledJourneyMemberRow {
  readonly org_id: string;
  readonly workspace_id: string;
  readonly event_id: string;
  readonly journey_id: string;
  readonly state: JourneyMemberState;
  readonly journey_last_received_at: Date;
  readonly settled_run_seq: number;
}
export interface SettledJourneyRevisionRow {
  readonly org_id: string;
  readonly workspace_id: string;
  readonly run_id: string;
  readonly run_started_at: Date;
  readonly kind: JourneyRevisionKind;
  readonly journey_id: string;
  readonly related_journey_ids: readonly string[];
  readonly events: number;
}
export type SettledJourneysReaderClient = Pick<RawClickHouseClient, 'query'>;
export type SettledJourneysWriterClient = Pick<RawClickHouseClient, 'insert'>;
export type SettledJourneysMaintainClient = Pick<
  RawClickHouseClient,
  'query' | 'command'
>;
export interface ClickHouseSettledJourneysClients {
  readonly reader: SettledJourneysReaderClient;
  readonly writer: SettledJourneysWriterClient;
  readonly maintain: SettledJourneysMaintainClient;
}
export interface SettledInsertOptions {
  /** Stable flush/batch identifier; combined with chunk index and content hash. */
  readonly dedupTokenPrefix: string;
}
export interface SettledReadOptions {
  readonly sequential?: boolean;
}
export interface SettledJourneyCountOptions extends SettledReadOptions {
  /** Counts only journeys that last received at or after this instant. */
  readonly receivedFrom?: Date;
  /** Counts only journeys that last received strictly before this instant. */
  readonly receivedBefore?: Date;
}
export interface SettledRevisionCountOptions extends SettledReadOptions {
  /** Counts only the revisions of runs that started at or after this instant. */
  readonly runsStartedFrom?: Date;
  /**
   * Counts only the revisions of settled runs: every run that started at or
   * before `startedAtOrBefore` (a run settles no later than it starts), and
   * the runs in `laterRunIds`, which started after it but settled by it.
   */
  readonly settledRuns?: {
    readonly startedAtOrBefore: Date;
    readonly laterRunIds: readonly string[];
  };
}
/** Read-only ClickHouse lookups over settled journeys and members. */
export interface ClickHouseSettledJourneysReader {
  /** One page of matching settled journeys, the latest received first. */
  listSettledJourneys(
    scope: WorkspaceScope,
    input: SettledRange & {
      readonly filters: NormalizedJourneyFilters;
      readonly offset: number;
      readonly limit: number;
    },
  ): Promise<SettledJourneyListRow[]>;
  /** How many settled journeys match, up to `cap`. */
  countSettledJourneysMatching(
    scope: WorkspaceScope,
    input: SettledRange & {
      readonly filters: NormalizedJourneyFilters;
      readonly cap: number;
    },
  ): Promise<number>;
  /** The journeys pages' exact totals over matching settled journeys. */
  summarizeSettledJourneys(
    scope: WorkspaceScope,
    input: SettledRange & {
      readonly filters: NormalizedJourneyFilters;
    },
  ): Promise<SettledJourneyTotals>;
  /** Matching settled journeys per surface they touched. */
  summarizeSettledJourneySurfaces(
    scope: WorkspaceScope,
    input: SettledRange & {
      readonly filters: NormalizedJourneyFilters;
    },
  ): Promise<
    {
      readonly surface: JourneySurface;
      readonly journeys: number;
    }[]
  >;
  /** These settled journeys' columns, by id, in no order. */
  findSettledJourneyHeads(
    scope: WorkspaceScope,
    journeyIds: readonly string[],
    range: SettledRange,
  ): Promise<SettledJourneyListRow[]>;
  /**
   * The part of a settled journey's stored `detail` that these steps touch,
   * in its stored shape, as `findJourneyStepDetail` cuts it in PostgreSQL;
   * undefined once a later run has replaced the journey. The cut is made in
   * ClickHouse, so the whole `detail` never leaves it.
   */
  findSettledJourneyStepDetail(
    scope: WorkspaceScope,
    input: SettledRange & {
      readonly journeyId: string;
      readonly runId: string;
      readonly eventIds: readonly string[];
    },
  ): Promise<unknown>;
  /**
   * The keys of a settled journey's `detail` its facts and step pages read,
   * each null where the stored detail has none; with `runId`, only while
   * that run's version is the current one.
   */
  findSettledJourneySource(
    scope: WorkspaceScope,
    input: SettledRange & {
      readonly journeyId: string;
      readonly runId?: string;
    },
  ): Promise<SettledJourneySource | null>;
  /**
   * Who holds each of these events among settled journeys, a batch at a
   * time: the latest flush's owner of each, kept only where that journey
   * last received before `range.before`.
   */
  findSettledEventOwners(
    scope: WorkspaceScope,
    eventIds: readonly string[],
    range: SettledRange,
  ): Promise<SettledEventOwner[]>;
  /**
   * Every current member of these settled journeys, by the `by_journey`
   * projection and then `FINAL` on the event, as `findSettledJourneyMembers`
   * reads one journey's.
   */
  findSettledMembersOfJourneys(
    scope: WorkspaceScope,
    journeyIds: readonly string[],
  ): Promise<
    {
      readonly event_id: string;
      readonly journey_id: string;
      readonly state: JourneyMemberState;
    }[]
  >;
  /** Settled journeys started in `[lowerMs, upperMs)`, grouped by UTC start day. */
  countSettledJourneysByStartDay(
    scope: WorkspaceScope,
    input: SettledRange & {
      readonly lowerMs: number;
      readonly upperMs: number;
    },
  ): Promise<
    {
      readonly day: string;
      readonly sessions: number;
    }[]
  >;
  /**
   * Settled journeys in `[weekStart, before)`, newest first up to `limit`,
   * bucketed on each side of `dayStart` as admin `findRecentJourneyTotals`
   * aggregates PostgreSQL rows.
   */
  findRecentSettledJourneyTotals(
    scope: WorkspaceScope,
    input: SettledRange & {
      readonly dayStart: Date;
      readonly weekStart: Date;
      readonly limit: number;
    },
  ): Promise<
    {
      readonly in_last_day: boolean;
      readonly journeys: string;
      readonly one_step: string;
      readonly proven: string;
      readonly steps: string;
      readonly cross_surface: string;
      readonly browser_and_server: string;
    }[]
  >;
  /**
   * One keyset page of a flushed run's revisions in PostgreSQL's
   * `journey_revision_kind` enum order, then `journey_id`.
   */
  findSettledRunRevisionsPage(
    scope: WorkspaceScope,
    input: {
      readonly runId: string;
      readonly after?: {
        readonly kind: JourneyRevisionKind;
        readonly journeyId: string;
      };
      readonly limit: number;
    },
  ): Promise<
    {
      readonly kind: JourneyRevisionKind;
      readonly journey_id: string;
      readonly related_journey_ids: string[];
      readonly events: number;
    }[]
  >;
  /** Keyset page of settled journeys ordered by `(last_received_at DESC, id DESC)`. */
  listSettledJourneysKeyset(
    scope: WorkspaceScope,
    input: SettledRange & {
      readonly cursor?: {
        readonly at: Date;
        readonly key: string;
      };
      readonly limit: number;
    },
  ): Promise<SettledJourneyListRow[]>;
  /** Page of settled journey ids and step counts, by id after `after`. */
  findSettledJourneyStepCountsPage(
    scope: WorkspaceScope,
    input: SettledRange & {
      readonly after: string | null;
      readonly limit: number;
    },
  ): Promise<
    {
      readonly id: string;
      readonly steps: number;
    }[]
  >;
  /** Full settled journey rows for these ids, ordered by `id ASC`. */
  findSettledJourneysByIds(
    scope: WorkspaceScope,
    journeyIds: readonly string[],
    range?: SettledRange,
  ): Promise<SettledJourneyRow[]>;
  /** Settled journeys' labels and proof structure for `journey-run-truth`. */
  findSettledJourneyLabels(
    scope: WorkspaceScope,
    journeyIds: readonly string[],
    range: SettledRange,
  ): Promise<
    {
      readonly id: string;
      readonly actor_kind: JourneyActorKind;
      readonly actor_name: string | null;
      readonly actor_harness: string | null;
      readonly run_id: string;
      readonly behaviour: unknown;
      readonly identity: unknown;
      readonly journey: unknown;
      readonly links: unknown;
      readonly clock_offsets: unknown;
    }[]
  >;
  /** Settled signed-in witness journeys overlapping any of `ranges` in `[from, before)`. */
  findSettledWitnessJourneys(
    scope: WorkspaceScope,
    input: SettledRange & {
      readonly from: Date;
      readonly ranges: readonly {
        readonly fromMs: number;
        readonly toMs: number;
      }[];
      readonly excludeJourneyIds: readonly string[];
    },
  ): Promise<
    {
      readonly id: string;
      readonly first_received_at: Date | null;
    }[]
  >;
  /** Full settled journey rows whose `last_received_at` is in `[from, before)`, by id. */
  findSettledJourneysInRangePage(
    scope: WorkspaceScope,
    input: {
      readonly from: Date;
      readonly before: Date;
      readonly after: string | null;
      readonly limit: number;
    },
  ): Promise<SettledJourneyRow[]>;
  /**
   * Alert outcomes counted by who walked their settled journey: per the
   * outcome's job, result and stop, the journey's harness (else its
   * actor), model and whether every step was proven, as the Alerts
   * page's PostgreSQL counts group them. Only agents' journeys count, and
   * outcomes whose journey ClickHouse does not hold settled before
   * `range.before` are not counted, as an inner join leaves them out.
   */
  countSettledOutcomeAgents(
    scope: WorkspaceScope,
    outcomes: readonly {
      readonly journey_id: string;
      readonly workflow_id: string | null;
      readonly result: string | null;
      readonly stop_id: string | null;
    }[],
    range: SettledRange,
  ): Promise<
    {
      readonly workflow_id: string | null;
      readonly result: string | null;
      readonly stop_id: string | null;
      readonly agent: string | null;
      readonly model: string | null;
      readonly proven: boolean;
      readonly count: number;
    }[]
  >;
  /**
   * How many of these outcomes, by the key each carries, belong to an
   * agent's settled journey ClickHouse holds before `range.before`: the
   * Alerts page's counts that need no more of the journey than its kind.
   */
  countSettledAgentOutcomes(
    scope: WorkspaceScope,
    outcomes: readonly {
      readonly journey_id: string;
      readonly key: string;
    }[],
    range: SettledRange,
  ): Promise<Map<string, number>>;
  /**
   * The run and last receive ClickHouse holds for each of these journeys:
   * what the hot-window prune checks a PostgreSQL row against before it
   * deletes it.
   */
  findSettledJourneyVersions(
    scope: WorkspaceScope,
    journeyIds: readonly string[],
  ): Promise<
    {
      readonly id: string;
      readonly run_id: string;
      readonly last_received_at: Date;
    }[]
  >;
  findSettledJourneyById(
    scope: WorkspaceScope,
    journeyId: string,
    options?: SettledReadOptions,
  ): Promise<SettledJourneyRow | null>;
  findSettledJourneyHoldingEvent(
    scope: WorkspaceScope,
    eventId: string,
    options?: SettledReadOptions,
  ): Promise<SettledJourneyMemberRow | null>;
  /**
   * Two-stage projection-accelerated member lookup: the inner non-FINAL
   * subquery uses the `by_journey` projection to collect candidate event IDs,
   * and the outer FINAL query resolves the current winning owner per event ID
   * via the primary sort key `(org_id, workspace_id, event_id)`.
   */
  findSettledJourneyMembers(
    scope: WorkspaceScope,
    journeyId: string,
    eventIds?: readonly string[],
    options?: SettledReadOptions,
  ): Promise<SettledJourneyMemberRow[]>;
  countSettledJourneys(
    scope: WorkspaceScope,
    options?: SettledJourneyCountOptions,
  ): Promise<number>;
  countSettledJourneysByActorKind(
    scope: WorkspaceScope,
    options?: SettledJourneyCountOptions,
  ): Promise<Partial<Record<JourneyActorKind, number>>>;
  countSettledJourneyMembers(
    scope: WorkspaceScope,
    options?: SettledJourneyCountOptions,
  ): Promise<number>;
  countSettledJourneyRevisions(
    scope: WorkspaceScope,
    options?: SettledRevisionCountOptions,
  ): Promise<number>;
}
/**
 * A settled journey's columns as the journeys pages read a stored one
 * (`journeys-repository.ts`), with what its detail page adds: never its
 * stored `detail`.
 */
export interface SettledJourneyListRow {
  readonly id: string;
  readonly run_id: string;
  readonly anchor_event_id: string;
  readonly anchor_basis: JourneyAnchorBasis;
  readonly entry_event_id: string;
  readonly actor_kind: JourneyActorKind;
  readonly actor_name: string | null;
  readonly actor_basis: JourneyActorBasis | null;
  readonly actor_signed_in: boolean;
  readonly actor_harness: string | null;
  readonly actor_model: string | null;
  readonly operator: string | null;
  readonly events: number;
  readonly proven: number;
  readonly inferred: number;
  readonly ambiguous: number;
  readonly start_ms: number;
  readonly end_ms: number;
  readonly first_received_at: Date | null;
  readonly last_received_at: Date;
  readonly surfaces: JourneySurface[];
  readonly diagnostic: boolean;
}
/** The journeys pages' totals (`summarizeWorkspaceJourneys`). */
export interface SettledJourneyTotals {
  readonly total: number;
  readonly agents: number;
  readonly allProven: number;
  readonly withInferred: number;
  readonly withAmbiguous: number;
}
/**
 * Which settled journeys a read covers: those that last received strictly
 * before `before`, the instant the hot window in PostgreSQL starts from.
 */
export interface SettledRange {
  readonly before: Date;
  /**
   * Spans of `first_received_at` billing hides from list, count and summary
   * reads; none when absent.
   */
  readonly hidden?: readonly HiddenJourneyWindow[];
}
/** What a settled journey's facts and steps are read from. */
export interface SettledJourneySource {
  readonly run_id: string;
  readonly last_received_at: Date;
  readonly first_received_at: Date | null;
  readonly clock: unknown;
  readonly identity: unknown;
  readonly behaviour: unknown;
  readonly layers: unknown;
  readonly drivers: unknown;
}
export interface SettledEventOwner {
  readonly event_id: string;
  readonly journey_id: string;
  readonly state: JourneyMemberState;
  readonly journey_last_received_at: Date;
}
/**
 * ClickHouse write adapter for settled journeys, members, and revisions.
 * Rows are sorted canonically by natural key before chunking and hashed into
 * each chunk's `insert_deduplication_token` so retries with reordered input
 * remain idempotent while modified payloads are never silently dropped.
 */
export interface ClickHouseSettledJourneysWriter {
  insertSettledJourneys(
    scope: WorkspaceScope,
    rows: readonly SettledJourneyRow[],
    options: SettledInsertOptions,
  ): Promise<void>;
  insertSettledJourneyMembers(
    scope: WorkspaceScope,
    rows: readonly SettledJourneyMemberRow[],
    options: SettledInsertOptions,
  ): Promise<void>;
  insertSettledJourneyRevisions(
    scope: WorkspaceScope,
    rows: readonly SettledJourneyRevisionRow[],
    options: SettledInsertOptions,
  ): Promise<void>;
}
/**
 * ClickHouse maintenance adapter for settled-journey deletion.
 * Reads current member event IDs under `FINAL` before deleting so deleting a
 * journey cannot unmask older superseded versions of its member events.
 */
export interface ClickHouseSettledJourneysMaintainer {
  deleteSettledJourneys(
    scope: WorkspaceScope,
    journeyIds: readonly string[],
  ): Promise<void>;
}

export type ClickHouseSettledJourneysStore = ClickHouseSettledJourneysReader &
  ClickHouseSettledJourneysWriter &
  ClickHouseSettledJourneysMaintainer;
export function createClickHouseSettledJourneysReader(reader: RawStoreReader) {
  if (!reader.openSettledReader)
    throw new ConfigurationError(
      'Settled journey reads require the Cloud API entry point',
    );
  return reader.openSettledReader();
}

export function createClickHouseSettledJourneysWriter(
  writer: RawClickHouseClient,
) {
  if (!writer.openSettledWriter)
    throw new ConfigurationError(
      'Settled journey writes require the Cloud API entry point',
    );
  return writer.openSettledWriter();
}
