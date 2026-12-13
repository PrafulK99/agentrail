import {
  readsClickHouse,
  type RawEventStore,
  memberFrom,
} from '../../ports/raw-event-store.js';
import { normalizeJourneyFilters } from '@agentrail/contracts';
import type {
  Journey,
  JourneyFilterQuery,
  JourneySummaryResponse,
  JourneyInspectionRead,
  JourneyListQuery,
  JourneyListResponse,
  JourneyParams,
  JourneyStep,
  JourneyStepJoin,
  JourneyStepPage,
  PaginationQuery,
} from '@agentrail/contracts';
import type { DatabaseExecutor, DatabaseRuntime } from '@agentrail/db';
import {
  anchorEventOf,
  isNestedCall,
  NESTED_CALL,
  type Link,
} from '@agentrail/capture-schema';
import {
  isMcpTransportDiagnostic,
  linkageEventSchema,
  type LinkageEvent,
} from '@agentrail/capture-schema';

import {
  accessContextService,
  type AccessContextService,
  type OrganizationAccessContext,
} from '../../access/access-context-service.js';
import {
  journeyStepCursorScope,
  readJourneyStepCursor,
  writeJourneyStepCursor,
} from './journeys-cursor.js';
import { readPostgresCrawlerEventPage } from '../../adapters/raw-store/postgres-readers.js';
import { InvariantViolationError, recordNotFound } from '../../errors/index.js';
import { invalidCursor } from '../../domain/keyset-cursor.js';
import {
  findWorkspaceJourneyRun,
  findClickHouseEnteredAt,
} from './journeys-repository.js';
import {
  createJourneyReadStore,
  type JourneyListRow,
  type JourneyReadStore,
} from './read-store.js';
import { rawCrawlerOf } from './actors.js';
import { behaviourView } from './behaviour.js';
import { readHiddenJourneyWindows } from './hidden-windows-repository.js';
import {
  InconsistentLinkageError,
  linkedJourneyDetailSchema,
  storedBehaviourSchema,
  storedIdentitySchema,
} from './output.js';
import {
  journeyReference,
  presentJourneySteps,
} from './journeys-presentation.js';
import { placedStepsOf } from './views.js';
import { mcpCallOf, sdkMcpCallOf, sdkMcpSpanOf } from './sdk-mcp.js';
import {
  rawStoreFor,
  workspaceRawMode,
  readWorkspaceRaw,
  type RawStoreReader,
} from '../../adapters/raw-store/index.js';
import type { JourneyStepPlaceRow } from '../../ports/raw-event-store.js';

const RECENT_JOURNEY_MS = 5 * 60_000;

function includesRecentJourney(rows: readonly JourneyRow[]): boolean {
  const since = Date.now() - RECENT_JOURNEY_MS;
  return rows.some((row) => row.last_received_at.getTime() >= since);
}

/**
 * A workspace's journeys for its members: who walked each, where it began,
 * and each step with how it was joined to the rest. Who walked it and where
 * it began are its row's, worked out when it was linked.
 */
export interface JourneysService {
  summary(
    context: OrganizationAccessContext,
    workspaceId: string,
    query: JourneyFilterQuery,
  ): Promise<JourneySummaryResponse>;
  summaryForScope(
    scope: { readonly orgId: string; readonly workspaceId: string },
    query: JourneyFilterQuery,
  ): Promise<JourneySummaryResponse>;
  /**
   * Counts crawler visits directly from PostgreSQL raw events (used when
   * crawler visits are read without ClickHouse). Not included in `summaryForScope`
   * for `postgres`-mode workspaces whose crawler visits are already journeys.
   */
  postgresCrawlerVisitsForScope(
    scope: { readonly orgId: string; readonly workspaceId: string },
    query: JourneyFilterQuery,
  ): Promise<NonNullable<JourneySummaryResponse['crawlerVisits']>>;
  inspect(
    context: OrganizationAccessContext,
    params: JourneyParams,
  ): Promise<JourneyInspectionRead>;
  steps(
    context: OrganizationAccessContext,
    params: JourneyParams,
    query: PaginationQuery,
  ): Promise<JourneyStepPage>;
  list(
    context: OrganizationAccessContext,
    workspaceId: string,
    query: JourneyListQuery,
  ): Promise<JourneyListResponse>;
  listForScope(
    scope: { readonly orgId: string; readonly workspaceId: string },
    query: JourneyListQuery,
  ): Promise<JourneyListResponse>;
}

type JourneyRow = JourneyListRow;

/**
 * The proof a link's rule is, as a step's join; a span link is the trace's.
 * An inferred link of the nested-call layer is its own join: it read the
 * request a call ran inside, not the model.
 */
const JOINS = {
  trace: 'trace',
  trace_link: 'trace',
  session: 'session',
  marker: 'marker',
  registration: 'registration',
  inferred: 'inferred',
  [NESTED_CALL]: 'nested_call',
} as const satisfies Record<string, JourneyStepJoin>;

/** The join a stored link makes of the step it placed. */
const joinOf = (link: Pick<Link, 'rule' | 'identifier'>): keyof typeof JOINS =>
  isNestedCall(link) ? NESTED_CALL : link.rule;

const isoOf = (ms: number) => new Date(ms).toISOString();

/** What a run made of a journey: a reader's heading and steps must match. */
const representationOf = (row: {
  readonly id: string;
  readonly run_id: string;
}) => journeyReference(`${row.run_id}:${row.id}:source-lanes`);

/** Where a step came from, as a list row shows it: not when it was looked up. */
function placeOf({ actor: { location } }: LinkageEvent) {
  if (!location) return null;
  const { country, region, city, source } = location;
  return { country, region, city, source };
}

function journeyOf(row: JourneyRow, entry: LinkageEvent): Journey {
  return {
    id: row.id,
    diagnostic: row.diagnostic,
    actor: {
      kind: row.actor_kind,
      name: row.actor_name,
      basis: row.actor_basis,
      signedIn: row.actor_signed_in,
    },
    harness: row.actor_harness,
    operator: row.operator,
    location: placeOf(entry),
    steps: row.events,
    verified: row.diagnostic ? 0 : row.proven,
    inferred: row.diagnostic ? 0 : row.inferred,
    ambiguous: row.diagnostic ? 0 : row.ambiguous,
    surfaces: row.surfaces,
    entry: {
      surface: entry.surface,
      kind: entry.kind,
      http:
        entry.http === null
          ? null
          : {
              method: entry.http.method,
              host: entry.http.host,
              path: entry.http.path,
              status: entry.http.status,
            },
    },
    startedAt: isoOf(row.start_ms),
    endedAt: isoOf(row.end_ms),
    lastReceivedAt: row.last_received_at.toISOString(),
  };
}

/**
 * A step as members read it. Every step but the anchor was placed by a link
 * the journey stored, the last on its way to the anchor; one that names none
 * is a store that disagrees with itself.
 */
function stepOf(
  { step, event }: ReturnType<typeof placedStepsOf>[number],
  anchor: boolean,
  rules: ReadonlyMap<string, keyof typeof JOINS>,
  drivers: ReadonlyMap<string, JourneyStep['driver']>,
  sdkCalls: ReadonlyMap<string, NonNullable<JourneyStep['mcp']>>,
): JourneyStep {
  let joinedBy: JourneyStepJoin | null = null;
  if (!anchor) {
    const rule = step.placedBy === null ? undefined : rules.get(step.placedBy);
    if (rule === undefined)
      throw new InconsistentLinkageError(
        'A stored journey holds a step no stored link placed.',
      );
    joinedBy = JOINS[rule];
  }
  return {
    eventId: step.eventId,
    diagnostic: isMcpTransportDiagnostic(step),
    at: isoOf(step.correctedStart),
    durationMs:
      step.correctedEnd === null
        ? null
        : Math.max(0, step.correctedEnd - step.correctedStart),
    surface: step.surface,
    kind: step.kind,
    service: step.service,
    http:
      event.http === null
        ? null
        : {
            method: event.http.method,
            host: event.http.host,
            path: event.http.path,
            status: event.http.status,
            requestBytes: event.http.requestBytes,
            responseBytes: event.http.responseBytes,
          },
    mcp: mcpCallOf(event, sdkCalls.get(event.id)),
    cli:
      event.cli == null
        ? null
        : { name: event.cli.name, command: event.cli.command },
    client: step.client,
    userAgent: step.userAgent,
    location: step.location ?? null,
    evidence: anchor
      ? 'anchor'
      : step.state === 'proven'
        ? 'verified'
        : step.state,
    joinedBy,
    confidence: step.p,
    // A step that recorded no frames, or is no page view, has no driver.
    driver: drivers.get(step.eventId) ?? null,
  };
}

export function createJourneysService(deps: {
  readonly database: DatabaseRuntime['db'];
  readonly rawReader?: RawStoreReader | undefined;
  readonly accessContext?: AccessContextService;
  /**
   * Whether a journey's diagnostic flag is read from its column rather than
   * its stored events (`JOURNEYS_DIAGNOSTIC_COLUMN`); off unless set.
   */
  readonly diagnosticColumn?: boolean;
  /**
   * Where the workspace's journeys are read from: PostgreSQL, or its hot
   * window and ClickHouse's settled history (`read-store.ts`).
   */
  readonly readStore?: JourneyReadStore;
}): JourneysService {
  const { database: db, accessContext = accessContextService } = deps;
  const diagnosticColumn = deps.diagnosticColumn ?? false;
  const readStore =
    deps.readStore ??
    createJourneyReadStore({ database: db, rawReader: deps.rawReader });

  /** These rows' journeys, each with its entry event: one read a page. */
  async function describe(
    scope: { readonly orgId: string; readonly workspaceId: string },
    rows: readonly JourneyRow[],
    raw: RawEventStore,
  ): Promise<Journey[]> {
    if (rows.length === 0) return [];
    const entryRows = await raw.eventsByIds(
      scope,
      rows.map((row) => row.entry_event_id),
      memberFrom(rows),
    );
    const entries = new Map(
      entryRows
        .map((stored) => linkageEventSchema.parse(stored.event))
        .map((event) => [event.id, event]),
    );
    return rows.map((row) => {
      const entry = entries.get(row.entry_event_id);
      // The entry names a stored event; no foreign key enforces it any more.
      if (entry === undefined)
        throw new InconsistentLinkageError(
          'A stored journey begins with an event the workspace does not hold.',
        );
      return journeyOf(row, entry);
    });
  }

  /** The journey under this id: its columns, never its stored detail. */
  async function locate(
    context: OrganizationAccessContext,
    params: JourneyParams,
  ) {
    const workspace = await accessContext.requireWorkspace(
      db,
      context,
      params.workspaceId,
    );
    const scope = { orgId: workspace.orgId, workspaceId: params.workspaceId };
    const mode = await workspaceRawMode(db, scope);
    const row = await readStore.findJourney(db, scope, {
      diagnosticColumn: diagnosticColumn || readsClickHouse(mode),
      journeyId: params.journeyId,
      hiddenWindows: readHiddenJourneyWindows,
    });
    if (!row) throw recordNotFound('journey');
    return {
      scope,
      row,
      raw: rawStoreFor(mode, db, {
        reader: deps.rawReader,
        sequential: includesRecentJourney([row]),
      }),
    };
  }

  /**
   * The journey a replaced id became. An id names its anchor event, and every
   * linked event is in one journey, so where that event is now is the answer
   * however many runs moved it, and whichever part of a split kept it.
   */
  async function successorOf(
    scope: { readonly orgId: string; readonly workspaceId: string },
    journeyId: string,
  ) {
    const eventId = anchorEventOf(journeyId);
    if (eventId === undefined) return undefined;
    const member = await readStore.findJourneyHoldingEvent(db, scope, eventId);
    if (member === undefined) return undefined;
    // A successor billing hides is not found, as reading it directly would be.
    const successor = await readStore.findJourney(db, scope, {
      diagnosticColumn,
      journeyId: member.journey_id,
      hiddenWindows: readHiddenJourneyWindows,
    });
    return successor?.id;
  }

  /** What these events' server SDK spans called over MCP, by event id. */
  async function sdkMcpCallsOf(
    scope: { readonly orgId: string; readonly workspaceId: string },
    events: readonly LinkageEvent[],
    raw: RawEventStore,
  ) {
    const wanted = events.flatMap((event) => {
      const span = sdkMcpSpanOf(event);
      return span === null ? [] : [{ ...span, eventId: event.id }];
    });
    const records = await raw.telemetryRecords(scope, wanted);
    const calls = new Map<string, NonNullable<JourneyStep['mcp']>>();
    for (const { eventId, traceId, spanId } of wanted) {
      const record = records.find(
        (span) => span.traceId === traceId && span.spanId === spanId,
      );
      // OTLP ingest stores a step's span with it, but a source can also send
      // an event shaped like one as JSON, with no span: then nothing names
      // what it called, and it keeps its kind.
      const call = record === undefined ? null : sdkMcpCallOf(record);
      if (call !== null) calls.set(eventId, call);
    }
    return calls;
  }

  /** These places as a page of steps, from only the detail that touches them. */
  async function presentPage(
    scope: { readonly orgId: string; readonly workspaceId: string },
    row: Pick<JourneyRow, 'id' | 'first_received_at'> & {
      readonly run_id: string;
    },
    places: readonly JourneyStepPlaceRow[],
    raw: RawEventStore,
  ) {
    const eventIds = places.map((place) => place.event_id);
    const [stored, storedEvents] = await Promise.all([
      readStore.findJourneyStepDetail(db, scope, {
        journeyId: row.id,
        runId: row.run_id,
        eventIds,
      }),
      raw.eventsByIds(scope, eventIds, row.first_received_at ?? undefined),
    ]);
    // A later run replaced the journey between the two reads.
    if (stored === undefined) return invalidCursor();
    const events = storedEvents.map((event) =>
      linkageEventSchema.parse(event.event),
    );
    // The page's clock offsets: those of its events' instances.
    const instances = new Set(
      events.flatMap((event) =>
        event.resource.serviceInstanceId === null
          ? []
          : [event.resource.serviceInstanceId],
      ),
    );
    const whole = linkedJourneyDetailSchema.parse(stored);
    const detail = {
      ...whole,
      clockOffsets: whole.clockOffsets.filter((offset) =>
        instances.has(offset.instance),
      ),
    };
    const reached = [
      ...new Set(detail.links.flatMap((link) => [link.from, link.to])),
    ];
    const [members, candidates, sdkCalls] = await Promise.all([
      readStore.findJourneyMembers(db, scope, {
        journeyId: row.id,
        eventIds: reached,
      }),
      readStore.findAccessibleJourneys(db, scope, [
        ...new Set(detail.ambiguities.flatMap((item) => item.candidates)),
      ]),
      sdkMcpCallsOf(scope, events, raw),
    ]);
    const rules = new Map<string, keyof typeof JOINS>(
      detail.links.map((link) => [link.id, joinOf(link)]),
    );
    const changedFrom = new Map(
      places.map((place) => [place.event_id, place.changed_from]),
    );
    const drivers = new Map(
      // Stored without drivers: none of its steps was read for one.
      (detail.drivers ?? []).map((driver) => [
        driver.eventId,
        {
          kind: driver.kind,
          rule: driver.rule,
          // Stored before the model: no probability.
          p: driver.p ?? null,
          changedFrom: changedFrom.get(driver.eventId) ?? null,
        },
      ]),
    );
    const steps = placedStepsOf(
      places.map((place) => ({
        eventId: place.event_id,
        layer: place.layer,
      })),
      detail,
      events,
    ).map((placed) =>
      stepOf(
        placed,
        placed.step.eventId === detail.journey.anchor.eventId,
        rules,
        drivers,
        sdkCalls,
      ),
    );
    return presentJourneySteps({
      steps,
      detail,
      events,
      layers: new Map(places.map((place) => [place.event_id, place.layer])),
      inJourney: new Set(members.map((member) => member.event_id)),
      runId: row.run_id,
      accessibleJourneyIds: new Set(
        candidates.map((candidate) => candidate.id),
      ),
    });
  }

  /** Queue-only mode's crawler visits, which are no journeys there. */
  async function crawlerVisitsOf(
    scope: { readonly orgId: string; readonly workspaceId: string },
    filters: ReturnType<typeof normalizeJourneyFilters>,
  ) {
    const reader = deps.rawReader;
    if (reader?.crawlerVisits === undefined)
      throw new InvariantViolationError(
        'A workspace in clickhouse mode was summarized without a ClickHouse reader',
      );
    // Visits from before the workspace entered `clickhouse` are journeys.
    const entered = await findClickHouseEnteredAt(db, scope);
    if (entered === null)
      throw new InvariantViolationError(
        'A workspace in clickhouse mode has no time it entered clickhouse',
      );
    const asked = filters.from === null ? null : new Date(filters.from);
    const byCrawler = await reader.crawlerVisits(scope, {
      from: asked === null || asked < entered ? entered : asked,
      to: filters.to === null ? null : new Date(filters.to),
      surfaces: filters.surfaces,
    });
    return {
      total: byCrawler.reduce((sum, row) => sum + row.visits, 0),
      byCrawler,
    };
  }

  async function postgresCrawlerVisitsOf(
    executor: DatabaseExecutor,
    scope: { readonly orgId: string; readonly workspaceId: string },
    filters: ReturnType<typeof normalizeJourneyFilters>,
  ) {
    const counts = new Map<string, number>();
    let total = 0;
    let after: string | undefined;
    do {
      // eslint-disable-next-line no-await-in-loop -- the next page starts after this page’s last event ID.
      const page = await readPostgresCrawlerEventPage(
        executor,
        scope,
        filters,
        after,
      );
      for (const row of page) {
        const crawler = rawCrawlerOf(linkageEventSchema.parse(row.event));
        if (crawler === '') continue;
        counts.set(crawler, (counts.get(crawler) ?? 0) + 1);
        total += 1;
      }
      after = page.at(-1)?.event_id;
    } while (after !== undefined);
    return {
      total,
      byCrawler: [...counts]
        .map(([crawler, visits]) => ({ crawler, visits }))
        .sort(
          (a, b) =>
            b.visits - a.visits ||
            Buffer.compare(Buffer.from(a.crawler), Buffer.from(b.crawler)),
        ),
    };
  }

  function summaryForScope(
    scope: { readonly orgId: string; readonly workspaceId: string },
    query: JourneyFilterQuery,
  ): Promise<JourneySummaryResponse> {
    return readWorkspaceRaw(
      db,
      scope,
      deps.rawReader,
      async (tx, store, mode) => {
        const input = {
          diagnosticColumn: diagnosticColumn || readsClickHouse(mode),
          filters: normalizeJourneyFilters(query),
          hiddenWindows: readHiddenJourneyWindows,
        };
        const {
          totals,
          surfaces,
          recent: rows,
        } = await readStore.summarize(tx, scope, { ...input, recent: 8 });
        const recent = await describe(
          scope,
          rows,
          store(includesRecentJourney(rows)),
        );
        const crawlers =
          mode === 'clickhouse'
            ? await crawlerVisitsOf(scope, input.filters)
            : null;
        return {
          ...(crawlers === null ? {} : { crawlerVisits: crawlers }),
          ...totals,
          surfaces: surfaces.map((row) => ({
            surface: row.surface,
            journeys: row.journeys,
          })),
          recent: recent.map((journey) => ({
            id: journey.id,
            diagnostic: journey.diagnostic,
            actor: journey.actor,
            entry: journey.entry,
            steps: journey.steps,
            verified: journey.verified,
            inferred: journey.inferred,
            ambiguous: journey.ambiguous,
            lastReceivedAt: journey.lastReceivedAt,
          })),
        };
      },
    );
  }

  async function listForScope(
    scope: { readonly orgId: string; readonly workspaceId: string },
    query: JourneyListQuery,
  ): Promise<JourneyListResponse> {
    const mode = await workspaceRawMode(db, scope);
    const useDiagnosticColumn = diagnosticColumn || readsClickHouse(mode);
    const page = await readStore.listPage(scope, {
      diagnosticColumn: useDiagnosticColumn,
      filters: normalizeJourneyFilters(query),
      hiddenWindows: readHiddenJourneyWindows,
      page: query.page,
      pageSize: query.pageSize,
    });
    return {
      items: await describe(
        scope,
        page.rows,
        rawStoreFor(mode, db, {
          reader: deps.rawReader,
          sequential: includesRecentJourney(page.rows),
        }),
      ),
      total: page.total,
      page: page.page,
      pageSize: page.pageSize,
    };
  }

  return {
    summaryForScope,

    postgresCrawlerVisitsForScope(scope, query) {
      return postgresCrawlerVisitsOf(db, scope, normalizeJourneyFilters(query));
    },
    async summary(context, workspaceId, query) {
      const workspace = await accessContext.requireWorkspace(
        db,
        context,
        workspaceId,
      );
      return summaryForScope({ orgId: workspace.orgId, workspaceId }, query);
    },
    listForScope,
    async list(context, workspaceId, query) {
      const workspace = await accessContext.requireWorkspace(
        db,
        context,
        workspaceId,
      );
      return listForScope({ orgId: workspace.orgId, workspaceId }, query);
    },

    async inspect(context, params) {
      const workspace = await accessContext.requireWorkspace(
        db,
        context,
        params.workspaceId,
      );
      const scope = { orgId: workspace.orgId, workspaceId: params.workspaceId };
      // One snapshot: a run replacing the journey between the row and its
      // facts would answer one run's heading with another's span.
      const held = await readWorkspaceRaw(
        db,
        scope,
        deps.rawReader,
        async (tx, store, mode) => {
          const found = await readStore.findJourney(tx, scope, {
            diagnosticColumn: diagnosticColumn || readsClickHouse(mode),
            journeyId: params.journeyId,
            hiddenWindows: readHiddenJourneyWindows,
          });
          if (!found) return undefined;
          const raw = store(includesRecentJourney([found]));
          const facts = await raw.journeyFacts(scope, params.journeyId);
          return {
            row: found,
            facts,
            journeys: await describe(scope, [found], raw),
          };
        },
      );
      if (held === undefined) {
        const movedTo = await successorOf(scope, params.journeyId);
        if (movedTo === undefined) throw recordNotFound('journey');
        return { movedTo };
      }
      const { row, facts, journeys } = held;
      const run = await findWorkspaceJourneyRun(db, {
        ...scope,
        runId: row.run_id,
      });
      const [journey] = journeys;
      if (journey === undefined)
        throw new InconsistentLinkageError('A stored journey was not read.');
      if (
        facts === undefined ||
        facts.started_ms === null ||
        facts.ended_ms === null
      )
        throw new InconsistentLinkageError('A stored journey has no steps.');
      return {
        journey,
        behaviour:
          facts.behaviour === null
            ? null
            : behaviourView(
                storedBehaviourSchema.parse(facts.behaviour),
                facts.identity === null
                  ? undefined
                  : storedIdentitySchema.parse(facts.identity),
              ),
        visualization: {
          representation: representationOf(row),
          // Its run's end; once retention has deleted the run, the journey's
          // last receive, the latest instant the run is known to follow.
          computedAt: (run?.finished_at ?? row.last_received_at).toISOString(),
          startedAt: isoOf(facts.started_ms),
          endedAt: isoOf(facts.ended_ms),
          anchor: { eventId: row.anchor_event_id, basis: row.anchor_basis },
          signatures: facts.signatures,
          milestones: facts.milestones,
        },
      };
    },

    async steps(context, params, query) {
      const { scope, row, raw } = await locate(context, params);
      const cursorScope = journeyStepCursorScope(
        scope.orgId,
        scope.workspaceId,
        row.id,
        row.run_id,
      );
      const places = await raw.journeyStepPlaces(scope, {
        journeyId: row.id,
        runId: row.run_id,
        after: readJourneyStepCursor(cursorScope, query.cursor),
        limit: query.limit + 1,
      });
      const page = places.slice(0, query.limit);
      const last = page.at(-1);
      // A journey has steps, so none here is a later run or a forged position.
      if (last === undefined) return invalidCursor();
      return {
        representation: representationOf(row),
        ...(await presentPage(scope, row, page, raw)),
        nextCursor:
          places.length > query.limit
            ? writeJourneyStepCursor(cursorScope, last.position)
            : null,
      };
    },
  };
}
