import type { RawPipelineMode } from './raw-pipeline.js';
import type {
  DB,
  JourneyMemberState,
  JourneySurface,
  Selectable,
} from '@agentrail/db';
import type {
  JourneyInspection,
  JourneyStepDriver,
  PerformanceEvidence,
} from '@agentrail/contracts';

import type { TimestampTextCursor } from '../domain/keyset-cursor.js';
import type { TelemetrySpan } from '../modules/journey-ingest/otlp-schema.js';
import type {
  StoredTelemetryLogSummary,
  StoredTelemetrySpan,
} from '../modules/journey-linking/telemetry-projection.js';

/**
 * Where a workspace's raw journey events, browser frames and backend
 * telemetry are read from.
 * A workspace's pipeline mode selects PostgreSQL or ClickHouse. What the
 * linker derives (journeys, members, keys), the ingest ledger and telemetry
 * work stay in their PostgreSQL repositories.
 *
 * Every method takes the workspace's scope first and reads nothing outside
 * it. A linking run reads from a PostgreSQL snapshot or under a fixed
 * ClickHouse call watermark.
 */

/**
 * A span of event time, in milliseconds on the sources' clocks: where a
 * stored journey must lie for new events to reopen it (the linker's
 * `ReopenRange` is one).
 */
export interface EventTimeRange {
  readonly fromMs: number;
  readonly toMs: number;
}

export interface WorkspaceScope {
  readonly orgId: string;
  readonly workspaceId: string;
}

export type RawStoreMode = RawPipelineMode;

export function readsClickHouse(mode: RawStoreMode): boolean {
  return mode === 'clickhouse_reads' || mode === 'clickhouse';
}

export class RawStoreIncompleteError extends Error {
  override readonly name = 'RawStoreIncompleteError';
}

/**
 * A raw store's read failed. Unavailable: an outage a later attempt rides
 * out. Sticky: the store refuses the same read until someone acts. Query:
 * the read itself is wrong. Each keeps the store's query id when it has one.
 */
class RawStoreError extends Error {
  readonly queryId: string | undefined;

  constructor(
    message: string,
    options?: ErrorOptions & { queryId?: string | undefined },
  ) {
    super(message, options);
    this.queryId = options?.queryId;
  }
}

export class RawStoreUnavailableError extends RawStoreError {
  override readonly name = 'RawStoreUnavailableError';
}

export class RawStoreStickyError extends RawStoreError {
  override readonly name = 'RawStoreStickyError';
}

export class RawStoreQueryError extends RawStoreError {
  override readonly name = 'RawStoreQueryError';
}

/** Earliest known receive day. A journey from before the backfill has no bound. */
export function memberFrom(
  rows: readonly { first_received_at: Date | null }[],
) {
  let from: Date | undefined;
  for (const row of rows) {
    const at = row.first_received_at;
    if (at === null) return undefined;
    if (from === undefined || at < from) from = at;
  }
  return from;
}

/** Inclusive upper bound in PostgreSQL's receive-time and UUID order. */
export interface RawCallBound {
  readonly receivedAt: Date;
  readonly id: string;
}

export interface RawCall {
  readonly id: string;
  readonly received_at: Date;
}

export interface RawCallCounts {
  readonly accepted: number;
  readonly frame_batches: number;
  readonly span_records: number;
  readonly log_records: number;
}

/** A keyset page by a text key: rows after `after`, at most `limit`. */
export interface TextPage {
  readonly after: string | null;
  readonly limit: number;
}

type Column<
  Table extends keyof DB,
  Name extends keyof Selectable<DB[Table]>,
> = Selectable<DB[Table]>[Name];

/** A stored event as the collector stored it, parsed by its reader. */
export interface StoredEventRow {
  readonly event_id: string;
  readonly event: unknown;
}

/** A journey's member with its stored event, and where it stood. */
export interface MemberEventRow extends StoredEventRow {
  readonly journey_id: string;
  readonly state: JourneyMemberState;
}

/** A browser member with its stored event and the source that sent it. */
export interface BrowserMemberEventRow extends StoredEventRow {
  readonly journey_id: string;
  readonly source_id: string;
}

export interface FrameBatchFactRow {
  readonly batch_id: string;
  readonly page_event_id: string;
  readonly frame_count: number;
  readonly first_ms: number;
  readonly last_ms: number;
}

export interface FrameBatchRow {
  readonly batch_id: string;
  readonly page_event_id: string;
  readonly frames: unknown;
}

export interface TraceSpan {
  readonly traceId: string;
  readonly spanId: string;
}

export interface SurfaceEventCount {
  readonly surface: JourneySurface;
  /** As PostgreSQL counts it: a bigint, in text. */
  readonly events: string;
}

/** What a journey's heading shows, read over its steps in one pass. */
export interface JourneyFactsRow {
  readonly started_ms: number | null;
  readonly ended_ms: number | null;
  readonly signatures: number;
  readonly milestones: JourneyInspection['visualization']['milestones'];
  readonly behaviour: unknown;
  readonly identity: unknown;
}

/** A step's place in its journey's order, and who drove its tab before it. */
export interface JourneyStepPlaceRow {
  readonly position: number;
  readonly event_id: string;
  readonly layer: number;
  readonly changed_from: JourneyStepDriver | null;
}

/** The attempt whose exact-operation evidence is paged. */
export interface EvidenceAttempt {
  readonly id: string;
  readonly namespace_id: string;
  readonly environment: Column<'workflow_attempts', 'environment'>;
  readonly hash_key_id: string;
  readonly operation_hash: string;
}

/** One exact-operation fact of an attempt, with what it joins to now. */
export interface EvidenceRow {
  readonly event_id: string;
  readonly event_name: Column<'workflow_event_facts', 'event_name'>;
  readonly source_id: string;
  readonly occurred_at: Date;
  readonly received_at: Date;
  readonly invocation_id: Column<'workflow_event_facts', 'invocation_id'>;
  readonly binding_id: Column<'workflow_event_facts', 'binding_id'>;
  readonly included_attempt_id: string | null;
  readonly milestone_key: Column<
    'workflow_attempt_facts',
    'milestone_key'
  > | null;
  readonly journey_id: string | null;
  readonly membership_state: JourneyMemberState | null;
  readonly journey_run_id: string | null;
  readonly plugin_id: string | null;
  readonly plugin_name: string | null;
  readonly platform: Column<'plugins', 'platform'> | null;
  readonly deployment_ref: Column<'plugin_bindings', 'deployment_ref'> | null;
  readonly release_id: string | null;
  readonly release_label: Column<'plugin_releases', 'label'> | null;
  readonly artifact_sha256: Column<'plugin_releases', 'artifact_sha256'> | null;
  readonly duration_ms: number | null;
}

/** A stored event a capture holds, with the evidence fact it projected, if any. */
export interface HeldEvidenceRow {
  readonly event_id: string;
  readonly call_id: string;
  readonly hash_key_id: string | null;
  readonly evidence: PerformanceEvidence | null;
}

/** A capture's event with only the fields run truth's match reads. */
export interface MatchEventRow {
  readonly event_id: string;
  readonly source_id: string;
  readonly surface: JourneySurface;
  readonly start_ms: number;
  readonly kind: string;
  readonly end_ms: number | null;
  readonly hash_key_id: string | null;
  readonly egress: string | null;
  readonly jsonrpc_id: string | null;
  readonly user_agent: string | null;
  readonly markers: {
    readonly served: readonly { readonly value: string }[];
    readonly seen: readonly string[];
  };
  readonly http: {
    readonly method: string;
    readonly host: string;
    readonly path: string;
    readonly status: number | null;
    readonly tool?: string | null;
  } | null;
}

export interface MatchCallEvents {
  readonly events: readonly MatchEventRow[];
  readonly deadLetteredCallIds: readonly string[];
}

/** A stored event in full, with the call that brought it. */
export interface WindowEventRow extends StoredEventRow {
  readonly received_at: Date;
  readonly call_id: string;
  readonly linked: boolean;
}

/** A call one source sent that added events: what connector usage counts. */
export interface SourceCallRow {
  readonly id: string;
  readonly received_at: Date;
  /** The events it added, as its ledger row counts them. */
  readonly accepted: number;
}

/** An MCP request a call added, with its span's record where one is stored. */
export interface McpEventRow {
  readonly start_ms: number;
  readonly client: string | null;
  readonly principal_kind: string | null;
  readonly principal_id: string | null;
  readonly acting_user_id: string | null;
  readonly http_tool: string | null;
  readonly content_is_error: boolean | null;
  readonly span_name: string | null;
  readonly span_status: number | null;
  readonly span_error_type: string | null;
}

/** A stored step that could make an agent tool call row, with its span. */
export interface ToolCallStepRow {
  readonly event_id: string;
  readonly start_ms: number;
  readonly source_id: string;
  readonly call_id: string;
  /** Its source's kind. */
  readonly kind: string;
  readonly event: unknown;
  readonly span: unknown;
}

export interface RawEventStore {
  // Linking: a run's reads, inside its snapshot.

  /** The distinct raw rows each call brought, including copies across calls. */
  callCounts(
    scope: WorkspaceScope,
    calls: readonly RawCall[],
  ): Promise<Map<string, RawCallCounts>>;
  /**
   * The events these calls added, by event id: a run's calls whose events no
   * run has linked, as the run read them. An event two of them sent is its
   * first copy, across all of them. Each page reads the calls as given, never
   * the ledger: read again for every page, with a run's 10,000 calls in one
   * `= any(...)`, the ledger ran past PostgreSQL's 30 s statement timeout on
   * prod (Agentrail, 27 November 2026).
   */
  eventsOfCalls(
    scope: WorkspaceScope,
    input: TextPage & { readonly calls: readonly RawCall[] },
  ): Promise<StoredEventRow[]>;
  /** These journeys' members with their events, by event id. */
  memberEvents(
    scope: WorkspaceScope,
    input: TextPage & { readonly journeyIds: readonly string[] },
  ): Promise<MemberEventRow[]>;
  /**
   * Steps of open signed-in journeys the run is not reopening, near these
   * ranges, that show someone signed in on one of these addresses, by event
   * id: what the crowded-address check reads beside a run.
   */
  witnessSteps(
    scope: WorkspaceScope,
    input: TextPage & {
      readonly settledBefore: Date;
      readonly ranges: readonly [EventTimeRange, ...EventTimeRange[]];
      readonly addresses: readonly string[];
      readonly reopenedJourneyIds: readonly string[];
    },
  ): Promise<StoredEventRow[]>;
  /**
   * The page views whose frames these calls brought, by page view id: a
   * run's calls, as it read them, like `eventsOfCalls`.
   */
  framedPagesOfCalls(
    scope: WorkspaceScope,
    input: TextPage & { readonly calls: readonly RawCall[] },
  ): Promise<{ readonly page_event_id: string }[]>;
  /** What is known of these page views' frame batches before their frames are read. */
  frameBatchFacts(
    scope: WorkspaceScope,
    input: TextPage & { readonly pageEventIds: readonly string[] },
  ): Promise<FrameBatchFactRow[]>;
  /** These batches' frames, by batch id. */
  framesOfBatches(
    scope: WorkspaceScope,
    input: TextPage & { readonly batchIds: readonly string[] },
  ): Promise<FrameBatchRow[]>;
  /** Every batch of these page views' frames, by batch id: the admin panel's read. */
  framesOfPages(
    scope: WorkspaceScope,
    input: TextPage & { readonly pageEventIds: readonly string[] },
  ): Promise<FrameBatchRow[]>;
  /** How many spans each of these traces holds. */
  countTelemetrySpans(
    scope: WorkspaceScope,
    traceIds: readonly string[],
  ): Promise<Map<string, number>>;
  /** These traces' spans, by trace and span id. */
  telemetrySpans(
    scope: WorkspaceScope,
    traceIds: readonly string[],
  ): Promise<StoredTelemetrySpan[]>;
  /**
   * These traces' logs, counted by span: a log of a span not known here
   * counts in one unmatched group of its trace.
   */
  telemetryLogSummaries(
    scope: WorkspaceScope,
    traceIds: readonly string[],
    knownSpans: readonly TraceSpan[],
  ): Promise<StoredTelemetryLogSummary[]>;
  /** These spans' stored records. */
  telemetryRecords(
    scope: WorkspaceScope,
    spans: readonly TraceSpan[],
  ): Promise<TelemetrySpan[]>;
  /** How many events of each surface the calls received since a time added. */
  eventCountsBySurfaceSince(
    scope: WorkspaceScope,
    since: Date,
  ): Promise<SurfaceEventCount[]>;

  // Readers of stored events.

  /** The stored events under these ids. */
  eventsByIds(
    scope: WorkspaceScope,
    eventIds: readonly string[],
    from?: Date,
  ): Promise<StoredEventRow[]>;
  /** These journeys' browser members with their events, by event id. */
  browserMemberEvents(
    scope: WorkspaceScope,
    input: TextPage & { readonly journeyIds: readonly string[] },
  ): Promise<BrowserMemberEventRow[]>;
  /** These journeys' events, in `start_ms` order: their steps. */
  journeyStepEvents(
    scope: WorkspaceScope,
    journeyIds: readonly string[],
  ): Promise<{ readonly journey_id: string; readonly event: unknown }[]>;
  /**
   * Of these events, the ones a settled journey holds: one that last
   * received before `settledBefore`. Settled memberships stay fixed.
   */
  settledEntryIds(
    scope: WorkspaceScope,
    eventIds: readonly string[],
    settledBefore: Date,
  ): Promise<Set<string>>;
  /** What a journey as a whole shows, in one pass over its steps. */
  journeyFacts(
    scope: WorkspaceScope,
    journeyId: string,
  ): Promise<JourneyFactsRow | undefined>;
  /** A page of the journey's steps in the order its run stored. */
  journeyStepPlaces(
    scope: WorkspaceScope,
    input: {
      readonly journeyId: string;
      readonly runId: string;
      readonly after: number;
      readonly limit: number;
    },
  ): Promise<JourneyStepPlaceRow[]>;
  /** A page of an attempt's exact-operation evidence, oldest first. */
  evidencePage(
    scope: WorkspaceScope,
    attempt: EvidenceAttempt,
    cursor: TimestampTextCursor | undefined,
    limit: number,
  ): Promise<EvidenceRow[]>;
  /** These stored events, with the evidence fact each projected. */
  heldEvidence(
    scope: WorkspaceScope,
    eventIds: readonly string[],
  ): Promise<HeldEvidenceRow[]>;
  /** Run truth's event fields, plus calls permanently missing from raw storage. */
  matchEventsOfCalls(
    scope: WorkspaceScope,
    callIds: readonly string[],
  ): Promise<MatchCallEvents>;
  /**
   * A page of the events received in these ranges, in full, by the calls
   * that brought them, in (receive time, call, event) order.
   */
  callsInSpan(
    scope: WorkspaceScope,
    input: {
      readonly ranges: readonly { readonly from: Date; readonly to: Date }[];
      readonly after: {
        readonly receivedAt: Date;
        readonly callId: string;
        readonly eventId: string;
      } | null;
      readonly limit: number;
    },
  ): Promise<WindowEventRow[]>;
  /**
   * A page of one source's calls that added events, received from `floor`
   * and before `bound`, after `after`, oldest first in (receive time, id)
   * order: what connector usage counts, call by call. ClickHouse holds every
   * stored call for 13 months, where the PostgreSQL ledger of a `clickhouse`
   * workspace keeps a call 7 days.
   */
  sourceCallsAfter(
    scope: WorkspaceScope,
    input: {
      readonly sourceId: string;
      readonly after: {
        readonly receivedAt: Date;
        readonly id: string;
      } | null;
      readonly floor: Date;
      readonly bound: Date;
      readonly limit: number;
    },
  ): Promise<SourceCallRow[]>;
  /** The MCP requests these calls added, with their spans' records. */
  mcpEventsOf(
    scope: WorkspaceScope,
    calls: readonly RawCall[],
  ): Promise<McpEventRow[]>;
  /**
   * Workspaces holding a step that could make an agent tool call row, across
   * tenants: operator work for `support:agent-tool-calls` only, the bounded
   * exception in agentrail/packages/db/AGENTS.md.
   */
  workspacesWithToolCallSteps(): Promise<WorkspaceScope[]>;
  /** A page of the workspace's steps that could make a call row, by start then id. */
  toolCallStepsAfter(
    scope: WorkspaceScope,
    after: { readonly startMs: number; readonly eventId: string } | null,
    limit: number,
  ): Promise<ToolCallStepRow[]>;
}
