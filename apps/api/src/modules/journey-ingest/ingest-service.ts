import { callOf, recordAgentToolCalls } from '../agent-tool-analytics/index.js';
import {
  capturePerformanceFacts,
  readPerformanceAuthorization,
  validatePerformanceEvidence,
  type PerformanceAuthorization,
} from '../plugin-performance/index.js';
import {
  PayloadStorageFailedError,
  type PayloadPart,
  type PayloadStore,
  type StoredPayload,
} from '../../ports/payload-store.js';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { IpLocationLookup } from '../../ports/ip-location.js';
import type { IpLocation } from '@agentrail/capture-schema';

import type { RawPipelineMode } from '../../ports/raw-pipeline.js';
import type {
  DatabaseExecutor,
  DatabaseRuntime,
  JourneySourceKind,
  JsonValue,
} from '@agentrail/db';
import { BlobBackendError, BlobStorageError } from '@agentrail/blob-storage';
import type { RAW_CALL_ROUTES } from '@agentrail/contracts';
import {
  captureLedgerRawCall,
  workerLedgerRawCall,
} from './raw-call-message.js';
import { RawQueueRequestError } from '../../ports/raw-queue.js';
import type { CaptureObserver } from '../../ports/capture-observer.js';
import type { RawEventLog } from '../../ports/raw-event-log.js';
import type { CaptureRouting } from '../../ports/capture-routing.js';
import {
  carriesKeyedHash,
  type Fingerprint,
  type FrameBatch,
  type LinkageEvent,
  type UnstampedLinkageEvent,
  unstampedLinkageEventSchema,
} from '@agentrail/capture-schema';

import {
  accessContextService,
  type AccessContextService,
} from '../../access/access-context-service.js';
import {
  AuthenticationError,
  ConflictError,
  InvariantViolationError,
  RetryableThirdPartyError,
  ValidationError,
} from '../../errors/index.js';
import type { JourneyLinkRequests } from '../journey-linking/index.js';
import {
  findEvents,
  findFingerprints,
  findFrameBatches,
  findLiveSourceForIngest,
  findWorkspaceHashKey,
  insertEvents,
  insertFingerprints,
  insertFrameBatches,
  insertIngestCall,
  recordIngestCounts,
  sourceKeepsPayloads,
  touchLiveSource,
} from './repository.js';
import type {
  JourneyBrowserCall,
  JourneyBrowserPayloadCall,
  JourneyBrowserPayloadResult,
  JourneyBrowserResult,
  JourneyIngestRequest,
} from './schema.js';
import { hashedAddress, secretSha256 } from './service.js';
import type {
  NormalizedTelemetryBatch,
  TelemetryEntry,
  TelemetryLog,
  TelemetrySpan,
} from './otlp-schema.js';
import {
  refusedTelemetryResend,
  sameOtlpResend,
  spanKey,
  storeTelemetry,
  type TelemetryIngestCounts,
} from './otlp-service.js';
import { createSourceCache } from './source-cache.js';

/** The source a call's secret named, with the tenant taken from its row. */
export interface JourneyIngestSource {
  readonly sourceId: string;
  readonly orgId: string;
  readonly workspaceId: string;
  readonly kind: JourneySourceKind;
  /** Whether an Admin turned on keeping the payloads this source sends. */
  readonly payloadCapture: boolean;
  readonly performanceAuthorization?: PerformanceAuthorization;
  /**
   * Where the workspace's raw events go, as
   * the source cache last read it. A source an internal caller builds
   * without one is captured as `postgres`, as every call was before the
   * queue.
   */
  readonly pipelineMode?: RawPipelineMode;
}

/** A browser source supplied by an internal caller with an explicit key. */
export interface JourneyBrowserSource extends JourneyIngestSource {
  readonly hashKey: string;
}

export interface AuthenticatedIngestSource extends JourneyIngestSource {
  readonly ingestEventsPerSecond: number;
  readonly performanceAuthorization: PerformanceAuthorization;
  readonly pipelineMode: RawPipelineMode;
}

export interface IngestCall {
  readonly component: JourneyIngestRequest['component'];
  readonly events: readonly TelemetryEntry[];
  readonly tab?: string;
  readonly behaviour: readonly FrameBatch[];
  readonly fingerprints: readonly Fingerprint[];
  readonly unknownFields: number;
  readonly telemetry?: Pick<NormalizedTelemetryBatch, 'spans' | 'logs'>;
  readonly preserveSourceSurfaces?: boolean;
  /** The hashed address a browser call came from, stamped on its events. */
  readonly egress?: string;
  readonly location?: IpLocation | null;
  /** What the source's SDK captured of its MCP or WebMCP calls. */
  readonly payloads?: readonly PayloadPart[];
  /** The request's deadline, which object storage observes. */
  readonly signal?: AbortSignal;
}

interface InsertedItems {
  readonly events: readonly LinkageEvent[];
  readonly behaviour: readonly FrameBatch[];
  readonly fingerprints: readonly Fingerprint[];
  readonly spans: readonly TelemetrySpan[];
  readonly logs: readonly TelemetryLog[];
}

export interface PreparedCall {
  readonly source: JourneyIngestSource;
  readonly call: IngestCall;
  readonly receivedAt: Date;
  readonly events: readonly LinkageEvent[];
  readonly surfaces: JourneyIngestRequest['component']['surfaces'];
  readonly storedPayloads: readonly StoredPayload[];
  readonly sentParts: number;
  readonly unkept: number;
  readonly dropped: number;
  readonly received: { readonly [Key in keyof InsertedItems]: number };
  readonly grantsByEvent: ReadonlyMap<string, string | null | ValidationError>;
}

type IngestCounts = JourneyBrowserResult &
  Pick<TelemetryIngestCounts, 'spans' | 'logs'>;

interface PersistedCall {
  /** The ledger row's id. */
  readonly callId: string;
  /** What the ledger row holds as the call's unknown fields. */
  readonly unknownFields: number;
  readonly counts: IngestCounts;
  readonly payloads: JourneyBrowserPayloadResult['payloads'];
  readonly inserted: InsertedItems;
}

export interface JourneyIngestService {
  prepareCall(
    source: JourneyIngestSource,
    call: IngestCall,
  ): Promise<PreparedCall>;
  persistCall(prepared: PreparedCall): Promise<PersistedCall>;
  /** The live source a secret names, or null when it names none. */
  authenticate(secret: string): Promise<AuthenticatedIngestSource | null>;
  /** The live browser source a public key names, or null when it names none. */
  authenticateBrowser(key: string): Promise<AuthenticatedIngestSource | null>;
  /**
   * Stores a browser call's events, frames and fingerprints, all or none,
   * its events stamped with the keyed hash of the address the call came from.
   */
  ingestBrowser(
    source: JourneyBrowserSource | AuthenticatedIngestSource,
    call: JourneyBrowserCall,
    unknownFields: number,
    address: string,
    wire?: BrowserWire,
  ): Promise<JourneyBrowserResult>;
  /**
   * Stores one WebMCP tool run a page sent with its captured payload, as a
   * browser call's event is stored, and its payload where an Admin turned
   * capture on.
   */
  ingestBrowserPayload(
    source: JourneyBrowserSource | AuthenticatedIngestSource,
    call: JourneyBrowserPayloadCall,
    unknownFields: number,
    address: string,
    signal?: AbortSignal,
  ): Promise<JourneyBrowserPayloadResult>;
  /** Stores a call's events in the source's workspace, all or none. */
  ingest(
    source: JourneyIngestSource,
    request: JourneyIngestRequest,
    unknownFields: number,
    wire?: EventsWire,
  ): Promise<{ accepted: number; duplicates: number }>;
  /** OTLP evidence and its immutable entry events share the same commit. */
  ingestOtlp(
    source: JourneyIngestSource,
    batch: NormalizedTelemetryBatch,
    signal?: AbortSignal,
  ): Promise<TelemetryIngestCounts>;
}

/**
 * What the browser route knows of the request beyond its body: the JA4, ASN and country only where CloudFront sent them behind a
 * verified origin header, and the `User-Agent` the page's request carried.
 */
export interface BrowserWire {
  readonly ja4?: string | undefined;
  readonly asn?: number | undefined;
  readonly country?: string | undefined;
  readonly userAgent?: string | undefined;
}

export type EventsWire = Readonly<
  Record<string, string | string[] | undefined>
>;

/** What a service built without a payload store does when asked to keep one. */
const withoutPayloadStore: PayloadStore = {
  put: () =>
    Promise.reject(
      new InvariantViolationError(
        'This ingest service was built without a payload store',
      ),
    ),
  read: () =>
    Promise.reject(
      new InvariantViolationError(
        'This ingest service was built without a payload store',
      ),
    ),
};

/** The fixed answer to a secret that names no live source. */
export function unknownSourceError(): AuthenticationError {
  return new AuthenticationError(
    'This source secret is not valid. Send events with the secret of a source that has not been revoked.',
  );
}

/** A second send of an id that differs from what the workspace holds. */
function refusedResend(): ConflictError {
  return new ConflictError(
    'This workspace already holds a different event under an id just sent. A stored event never changes, so send a changed event under a new id.',
  );
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How far from a call's arrival its events' times may be. A component sends
 * what it saw as it happened, within seconds, a retry included; a month back
 * leaves room for a queue replayed after an outage, and a day ahead for a
 * visitor's clock set wrong. Anything further is no time a step happened, and
 * one stored would be a journey no member could read: a browser source's key
 * is public, and a time past what a date holds breaks every page it is on.
 */
const EARLIEST_MS = 30 * DAY_MS;
const LATEST_MS = DAY_MS;

function timedWithinReach(
  event: { readonly start: number; readonly end: number | null },
  receivedAt: Date,
): boolean {
  const arrived = receivedAt.getTime();
  return [event.start, ...(event.end === null ? [] : [event.end])].every(
    (time) => time >= arrived - EARLIEST_MS && time <= arrived + LATEST_MS,
  );
}

/**
 * How long a call's answer waits to hear that its link request was sent. The
 * call is already stored and the sweep links what a send misses within 15
 * minutes, so a slow Inngest is no reason to hold an answer until the
 * component's own 10 s runs out and it sends everything again.
 */
const LINK_REQUEST_WAIT_MS = 2_000;

/**
 * How often one workspace's failed sends to the raw-event queue reach Sentry: an outage fails every call of every workspace in a queue
 * mode, and each is already logged with its error, counted, and repaired
 * from PostgreSQL.
 */
const ENQUEUE_FAILURE_REPORT_MS = 60_000;

/** What capture's send of one call to the raw-event queue came to. */
export type RawEnqueueOutcome =
  | {
      readonly outcome: 'sent';
      /** From the commit to the send's answer, the claim's write included. */
      readonly enqueueMs: number;
    }
  | {
      readonly outcome: 'failed';
      readonly enqueueMs: number;
      readonly error: RawEnqueueFailedError;
      /** AWS's error code and request id, where AWS answered. */
      readonly awsCode: string | null;
      readonly awsRequestId: string | null;
    };

/** One call queue-only capture accepted onto the raw-event queue. */
export interface QueuedCallAccepted {
  readonly orgId: string;
  readonly workspaceId: string;
  readonly callId: string;
  readonly route: CaptureRoute;
  readonly events: number;
}

/** A call stored its events, and asking for them to be linked failed. */
export class JourneyLinkRequestNotSentError extends Error {
  override readonly name = 'JourneyLinkRequestNotSentError';
}

/**
 * A call committed in a queue mode, and putting it on the raw-event queue
 * failed. The call is stored and answered; the repair sweep sends it from
 * PostgreSQL once it has waited two minutes.
 */
export class RawEnqueueFailedError extends Error {
  override readonly name = 'RawEnqueueFailedError';
}

/** A workspace in a queue mode reached an API with no raw-event queue set. */
export class RawQueueUnconfiguredError extends Error {
  override readonly name = 'RawQueueUnconfiguredError';
}

/**
 * A call of a workspace in `clickhouse` mode could not be put on the
 * raw-event queue, which is the only place queue-only capture writes it:
 * nothing is stored, and the call is answered 503 so its sender sends it
 * again.
 */
function queueUnavailable(cause: Error): RetryableThirdPartyError {
  return new RetryableThirdPartyError(
    'These events could not be accepted just now, and nothing was stored. Send them again in a moment.',
    { cause },
  );
}

/** AWS's error code and request id for a failed send, where AWS answered. */
function awsDetailsOf(error: Error): {
  readonly awsCode: string | null;
  readonly awsRequestId: string | null;
} {
  if (error instanceof RawQueueRequestError)
    return {
      awsCode: error.details.code,
      awsRequestId: error.details.requestId,
    };
  if (error instanceof BlobBackendError)
    return {
      awsCode: error.details.providerCode,
      awsRequestId: error.details.requestId,
    };
  return { awsCode: null, awsRequestId: null };
}

/** Which capture route a queue-only call came in by (`RAW_CALL_ROUTES`). */
type CaptureRoute = (typeof RAW_CALL_ROUTES)[number];

/**
 * Whether a send finished within its wait. One that did not goes on without
 * the answer, since Inngest's client takes nothing to call it off with; one
 * that fails in time fails here.
 */
async function sentWithin(
  send: Promise<void>,
  waitMs: number,
): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<false>((resolve) => {
    timer = setTimeout(() => {
      resolve(false);
    }, waitMs);
  });
  try {
    return await Promise.race([send.then(() => true), expired]);
  } finally {
    clearTimeout(timer);
  }
}

/** Whether a stored item is what was just sent under its id, compared as JSON. */
function sameAsSent(stored: unknown, sent: unknown): boolean {
  return isDeepStrictEqual(stored, JSON.parse(JSON.stringify(sent)));
}

/** Keep the first facts under each key and reject an ambiguous call. */
function deduplicate<Item>(
  items: readonly Item[],
  key: (item: Item) => string,
  equal: (first: Item, next: Item) => boolean = isDeepStrictEqual,
  refusal: () => ConflictError = refusedResend,
  mergeEquivalent?: (first: Item, next: Item) => Item,
): Item[] {
  const unique = new Map<string, Item>();
  for (const item of items) {
    const id = key(item);
    const first = unique.get(id);
    if (first === undefined) unique.set(id, item);
    else if (!equal(first, item)) throw refusal();
    else if (mergeEquivalent !== undefined)
      unique.set(id, mergeEquivalent(first, item));
  }
  return [...unique.values()];
}

/**
 * Adds a call's batches of frames, each resent one compared with the one
 * stored under its id, and returns the ids it added.
 */
async function storeFrames(
  tx: DatabaseExecutor,
  scope: JourneyIngestSource & {
    readonly callId: string;
    readonly tab: string;
  },
  batches: readonly FrameBatch[],
): Promise<Set<string>> {
  const added = await insertFrameBatches(tx, { ...scope, batches });
  if (batches.length === 0) return added;
  const held = new Map(
    (
      await findFrameBatches(tx, {
        ...scope,
        batchIds: batches.map((batch) => batch.id),
      })
    ).map((stored) => [stored.batch_id, stored]),
  );
  for (const batch of batches) {
    const stored = held.get(batch.id);
    if (
      stored?.tab_id !== scope.tab ||
      stored.page_event_id !== batch.page ||
      !sameAsSent(stored.frames, batch.frames)
    )
      throw refusedResend();
  }
  return added;
}

/** As `storeFrames`, for a call's fingerprints. */
async function storeFingerprints(
  tx: DatabaseExecutor,
  scope: JourneyIngestSource & {
    readonly callId: string;
    readonly tab: string;
  },
  fingerprints: readonly Fingerprint[],
): Promise<Set<string>> {
  const added = await insertFingerprints(tx, { ...scope, fingerprints });
  if (fingerprints.length === 0) return added;
  const held = new Map(
    (
      await findFingerprints(tx, {
        ...scope,
        fingerprintIds: fingerprints.map((print) => print.id),
      })
    ).map((stored) => [stored.fingerprint_id, stored]),
  );
  for (const print of fingerprints) {
    const stored = held.get(print.id);
    if (
      stored?.tab_id !== scope.tab ||
      stored.page_event_id !== print.page ||
      !sameAsSent(stored.components, print.components)
    )
      throw refusedResend();
  }
  return added;
}

/** The fields the collector stamps, which no source sends. */
const STAMPED: ReadonlySet<string> = new Set([
  'tenant',
  'observedAt',
  'hashKeyId',
]);

/** A browser event with the hashed address its call came from. */
function withAddress(
  event: UnstampedLinkageEvent,
  egress: string,
  location: IpLocation | null,
): UnstampedLinkageEvent {
  return {
    ...event,
    actor: { ...event.actor, egress, location },
    redactions: [
      ...event.redactions,
      { field: 'actor.egress', reason: 'keyed_hash' },
    ],
  };
}

/** `withAddress` undone; an event stored before the collector stamped has neither. */
function withoutAddress(event: UnstampedLinkageEvent): UnstampedLinkageEvent {
  return event.actor.egress === null
    ? event
    : {
        ...event,
        actor: { ...event.actor, egress: null },
        redactions: event.redactions.slice(0, -1),
      };
}

/** A legacy worker reads sessions strictly and rejects the entire queued
 * call if even one event has the new field, including an explicit null. */
function withoutSessionSource(
  event: UnstampedLinkageEvent,
): UnstampedLinkageEvent {
  const { session } = event;
  return session?.source === undefined
    ? event
    : {
        ...event,
        session: { id: session.id, previousId: session.previousId },
      };
}

/** Location lookups and the provenance switch can change on redelivery.
 * Keep the first annotations, comparing the actual session ids on every retry. */
function eventFacts(event: UnstampedLinkageEvent): UnstampedLinkageEvent {
  return {
    ...withoutSessionSource(event),
    actor: { ...event.actor, location: undefined },
  };
}

function mergeOtlpEntry(
  first: TelemetryEntry,
  next: TelemetryEntry,
): TelemetryEntry {
  const { actor } = first.event;
  const { model } = next.event.actor;
  return actor.model === undefined && model !== undefined
    ? { ...first, event: { ...first.event, actor: { ...actor, model } } }
    : first;
}

/**
 * A stored event as its source sent it: without what the collector stamped,
 * and read by the schema as it is today, so an event stored before a field
 * was added, which has it filled on the way in now, is the same event when
 * its source sends it again. A page's address is the collector's too, so a
 * page that retries from another network sends the same event.
 */
function asSent(stored: JsonValue, addressStamped: boolean): JsonValue {
  if (typeof stored !== 'object' || stored === null || Array.isArray(stored))
    return stored;
  const sent = unstampedLinkageEventSchema.parse(
    Object.fromEntries(
      Object.entries(stored).filter(([field]) => !STAMPED.has(field)),
    ),
  );
  return JSON.parse(
    JSON.stringify(eventFacts(addressStamped ? withoutAddress(sent) : sent)),
  ) as JsonValue;
}

function validateCall(call: IngestCall, receivedAt: Date): void {
  if (
    !call.events.every(({ event }) => timedWithinReach(event, receivedAt)) ||
    (call.telemetry !== undefined &&
      (!call.telemetry.spans.every((span) =>
        timedWithinReach(span, receivedAt),
      ) ||
        !call.telemetry.logs.every(
          (log) =>
            log.timestamp === null ||
            timedWithinReach({ start: log.timestamp, end: null }, receivedAt),
        )))
  )
    throw new ValidationError(
      'An event is timed more than 30 days before this call arrived, or more than a day after. Send each event with the time it happened, on a clock set to the right time.',
    );
  // A hashed value is compared only with values hashed with its key, so one
  // whose key is unnamed could be compared with nothing.
  if (
    call.events.some(
      ({ event, hashKeyId }) => hashKeyId === null && carriesKeyedHash(event),
    )
  )
    throw new ValidationError(
      'An event carries a hashed address, principal, registration or session, and this call names no hash key. Name the key the component hashes with in component.hashKeyId.',
    );
}

export function createJourneyIngestService(deps: {
  readonly writeSessionSource?: boolean;
  readonly database: DatabaseRuntime['db'];
  /**
   * Where captured payloads are kept, before the call's transaction. A
   * service built without one (a test that captures none) throws on the
   * first payload it is asked to keep, rather than dropping it.
   */
  readonly payloads?: PayloadStore;
  /** Asked, after a call that added events or frames commits, to link its workspace. */
  readonly linkRequests: JourneyLinkRequests;
  /** Where an accepted call goes, by its workspace's raw pipeline mode. */
  readonly routing: CaptureRouting;
  /**
   * The raw-event queue, where a call of a workspace in `dual` or
   * `clickhouse_reads` goes after it commits. Absent where the queue is not
   * configured: such a call is stored and the failed send reported.
   */
  readonly rawEvents?: RawEventLog;
  /** Logs and reports a failure without changing the call's outcome. */
  readonly reportFailure: (error: Error) => void;
  readonly accessContext?: AccessContextService;
  readonly now?: () => Date;
  readonly locateAddress?: IpLocationLookup;
  /** Counts only committed capture; contains no payload or credentials. */
  readonly observeAccepted: (
    counts: JourneyBrowserResult &
      Pick<TelemetryIngestCounts, 'spans' | 'logs'>,
  ) => void;
  readonly observeNotification: (
    outcome: 'attempted' | 'sent' | 'timed-out' | 'failed',
  ) => void;
  /**
   * Counts each send of a call in a queue mode to the raw-event queue, and
   * how long it took, and records a failed one with its error, every time;
   * never called in `postgres` mode. Absent, the sends are not counted (a
   * test).
   */
  readonly observeEnqueue?: (outcome: RawEnqueueOutcome) => void;
  /**
   * Logs `raw call accepted` for each call queue-only capture put on the
   * queue, which the accepted-calls metric counts. Absent, not logged (a
   * test).
   */
  readonly observeQueued?: (call: QueuedCallAccepted) => void;
  /** capture observer's token and observations; absent, capture is as before. */
  readonly observer?: CaptureObserver;
}): JourneyIngestService {
  const {
    database: db,
    payloads: payloadStore = withoutPayloadStore,
    linkRequests,
    routing,
    rawEvents,
    reportFailure,
    accessContext = accessContextService,
    now = () => new Date(),
    locateAddress = () => Promise.resolve(null),
    observeAccepted,
    observeNotification,
    observeEnqueue = () => undefined,
    observeQueued = () => undefined,
    observer,
  } = deps;
  /** When each workspace's last failed send was reported, by workspace id. */
  const enqueueFailureReportedAt = new Map<string, number>();
  const sourceFromHash = createSourceCache<AuthenticatedIngestSource>(
    async (hash) => {
      const source = await findLiveSourceForIngest(db, hash);
      if (source === undefined) return undefined;
      return {
        ...source,
        performanceAuthorization: await readPerformanceAuthorization(
          db,
          source,
        ),
      };
    },
    () => now().getTime(),
    reportFailure,
  );

  return {
    prepareCall,
    persistCall,
    authenticate: (secret) => sourceFromHash(secretSha256(secret)),

    authenticateBrowser: async (key) => {
      const source = await sourceFromHash(secretSha256(key));
      return source?.kind === 'browser' ? source : null;
    },

    async ingest(source, request, unknownFields, wire = {}) {
      const receivedAt = now();
      const stored = (
        await store(
          source,
          {
            ...request,
            events: request.events.map((received) => {
              const { performance, ...event } =
                observer?.schemas?.eventForStorage(received) ?? received;
              return {
                event,
                ...(performance === undefined ? {} : { performance }),
                hashKeyId: request.component.hashKeyId ?? null,
              };
            }),
            behaviour: [],
            fingerprints: [],
            unknownFields,
          },
          'events',
        )
      ).events;
      observer?.observeEvents({ tenant: source, request, receivedAt, wire });
      return stored;
    },

    async ingestBrowser(source, call, unknownFields, address, wire = {}) {
      const receivedAt = now();
      const { egress, hashKeyId } = hashedAddress(
        await currentBrowserHashKey(source),
        address,
      );
      const location = await locateAddress(address);
      const result = await store(
        source,
        {
          ...call,
          events: call.events.map((event) => ({ event, hashKeyId })),
          unknownFields,
          egress,
          location,
        },
        'browser',
      );
      const extra = observer
        ? await observer.observeBrowser({
            tenant: source,
            call,
            address,
            egress,
            receivedAt,
            wire,
          })
        : {};
      return {
        events: result.events,
        behaviour: result.behaviour,
        fingerprints: result.fingerprints,
        ...extra,
      };
    },

    async ingestBrowserPayload(source, call, unknownFields, address, signal) {
      const { egress, hashKeyId } = hashedAddress(
        await currentBrowserHashKey(source),
        address,
      );
      const location = await locateAddress(address);
      const result = await store(
        source,
        {
          component: call.component,
          tab: call.tab,
          events: [{ event: call.event, hashKeyId }],
          behaviour: [],
          fingerprints: [],
          unknownFields,
          egress,
          location,
          payloads: [{ eventId: call.event.id, ...call.payload }],
          ...(signal === undefined ? {} : { signal }),
        },
        'browser_payloads',
      );
      return { events: result.events, payloads: result.payloads };
    },

    async ingestOtlp(source, batch, signal) {
      const receivedAt = now();
      const afterStore =
        batch.observedSpans !== undefined && batch.observedSpans.length > 0
          ? observer?.prepareOtlp?.({
              tenant: { orgId: source.orgId, workspaceId: source.workspaceId },
              spans: batch.observedSpans,
              receivedAt,
            })
          : undefined;
      const { spans, logs } = batch;
      const records = [...spans, ...logs];
      const result = await store(
        source,
        {
          component: {
            name: 'opentelemetry-otlp',
            version: '1.9.0',
            surfaces: [
              ...new Set(records.flatMap((record) => record.surfaces ?? [])),
            ],
          },
          events: batch.events,
          behaviour: [],
          fingerprints: [],
          unknownFields: 0,
          telemetry: { spans, logs },
          preserveSourceSurfaces: records.every(
            (record) => record.surfaces === null,
          ),
          ...(signal === undefined ? {} : { signal }),
          // A traces export normalizes to spans, a logs export to logs.
        },
        batch.logs.length > 0 ? 'otlp_logs' : 'otlp_traces',
      );
      if (afterStore !== undefined) await afterStore();
      return { events: result.events, spans: result.spans, logs: result.logs };
    },
  };

  function currentBrowserHashKey(
    source: JourneyBrowserSource | AuthenticatedIngestSource,
  ): Promise<string> {
    // The Postgres writer still observes a replacement as soon as it commits.
    // The key carried by an already-resolved internal caller is explicit.
    return 'hashKey' in source
      ? Promise.resolve(source.hashKey)
      : findWorkspaceHashKey(db, source);
  }

  async function store(
    source: JourneyIngestSource,
    call: IngestCall,
    route: CaptureRoute,
  ) {
    const prepared = await prepareCall(source, call);
    const destination = routing.destinationOf(
      source.pipelineMode ?? 'postgres',
    );
    if (destination === 'queue-only') return enqueueQueueOnly(prepared, route);
    const persisted = await persistCall(prepared);
    if (destination === 'persist-then-queue')
      await enqueueCaptured(prepared, persisted);
    return { ...persisted.counts, payloads: persisted.payloads };
  }

  /**
   * Reports a workspace's failed send at most once a minute: every one is
   * logged with its error and counted (`observeEnqueue`), and the repair
   * sweep sends each again. Only the last minute's reports are remembered.
   */
  function reportEnqueueFailure(
    workspaceId: string,
    error: RawEnqueueFailedError,
  ): void {
    const at = now().getTime();
    for (const [reported, last] of enqueueFailureReportedAt)
      if (at - last >= ENQUEUE_FAILURE_REPORT_MS)
        enqueueFailureReportedAt.delete(reported);
    if (enqueueFailureReportedAt.has(workspaceId)) return;
    enqueueFailureReportedAt.set(workspaceId, at);
    reportFailure(error);
  }

  /**
   * After the commit, never inside it: the rows this call newly inserted go
   * on the raw-event queue, written by capture's own ledger. A send that
   * fails leaves the call stored, answered and unstored in ClickHouse; it
   * is counted and reported, and the repair sweep sends it from PostgreSQL.
   */
  async function enqueueCaptured(
    prepared: PreparedCall,
    persisted: PersistedCall,
  ): Promise<void> {
    const { source, call, receivedAt } = prepared;
    const { inserted, counts } = persisted;
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);
    // Logged with its error every time; reported at most once a minute.
    const failed = (
      error: RawEnqueueFailedError,
      aws: { readonly code: string | null; readonly requestId: string | null },
    ) => {
      observeEnqueue({
        outcome: 'failed',
        enqueueMs: elapsed(),
        error,
        awsCode: aws.code,
        awsRequestId: aws.requestId,
      });
      reportEnqueueFailure(source.workspaceId, error);
    };
    if (rawEvents === undefined) {
      failed(
        new RawEnqueueFailedError(
          'A journey ingest call of a workspace in a queue mode was stored, and this API has no raw-event queue to send it to',
          {
            cause: new RawQueueUnconfiguredError(
              'RAW_QUEUE_URL is not set for this API',
            ),
          },
        ),
        { code: null, requestId: null },
      );
      return;
    }
    const message = captureLedgerRawCall({
      callId: persisted.callId,
      orgId: source.orgId,
      workspaceId: source.workspaceId,
      sourceId: source.sourceId,
      receivedAt,
      componentName: call.component.name,
      componentVersion: call.component.version,
      counts: {
        events: counts.events.accepted,
        frameBatches: counts.behaviour.accepted,
        fingerprints: counts.fingerprints.accepted,
        spanRecords: counts.spans.accepted,
        logRecords: counts.logs.accepted,
        unknownFields: persisted.unknownFields,
        payloadsDropped: persisted.payloads.dropped,
      },
      events: inserted.events,
      behaviour: inserted.behaviour,
      fingerprints: inserted.fingerprints,
      tab: call.tab ?? '',
      spans: inserted.spans,
      logs: inserted.logs,
    });
    try {
      await rawEvents.send(message);
    } catch (error: unknown) {
      if (
        !(error instanceof RawQueueRequestError) &&
        !(error instanceof BlobStorageError)
      )
        throw error;
      failed(
        new RawEnqueueFailedError(
          'A journey ingest call was stored, and sending it to the raw-event queue failed',
          { cause: error },
        ),
        error instanceof RawQueueRequestError
          ? { code: error.details.code, requestId: error.details.requestId }
          : error instanceof BlobBackendError
            ? {
                code: error.details.providerCode,
                requestId: error.details.requestId,
              }
            : { code: null, requestId: null },
      );
      return;
    }
    observeEnqueue({ outcome: 'sent', enqueueMs: elapsed() });
  }

  /**
   * Queue-only capture: the prepared call
   * goes on the raw-event queue and nothing is written to PostgreSQL; the
   * ingest worker writes its ledger row and side effects, and asks for it to
   * be linked. Evidence a cached grant or deployment refuses is refused here,
   * synchronously, so it never reaches a flush of many workspaces. The
   * answer counts duplicates within the call only: a resend across calls is
   * known only once it is read. A send that fails stores nothing and is
   * answered 503.
   */
  async function enqueueQueueOnly(prepared: PreparedCall, route: CaptureRoute) {
    const { source, call, receivedAt, events, grantsByEvent } = prepared;
    for (const outcome of grantsByEvent.values())
      if (outcome instanceof ValidationError) throw outcome;
    const started = performance.now();
    // Logged with its error every time; the 503 is what the sender acts on.
    const failed = (cause: Error) => {
      const error = new RawEnqueueFailedError(
        'A journey ingest call of a workspace in clickhouse mode could not be sent to the raw-event queue, and nothing was stored',
        { cause },
      );
      observeEnqueue({
        outcome: 'failed',
        enqueueMs: Math.round(performance.now() - started),
        error,
        ...awsDetailsOf(cause),
      });
      return queueUnavailable(cause);
    };
    if (rawEvents === undefined)
      throw failed(
        new RawQueueUnconfiguredError(
          'A workspace in clickhouse mode sent a call, and RAW_QUEUE_URL is not set for this API',
        ),
      );
    const steps = call.events.map((entry, index) => {
      const event = events[index];
      if (event === undefined)
        throw new InvariantViolationError(
          'A stamped event is missing for a sent one',
        );
      return { entry, event };
    });
    const verified = source.kind !== 'browser';
    // The payloads the worker keeps: those of steps that make a tool call
    // row, as `recordAgentToolCalls` keeps only those.
    const calling = new Set(
      steps.flatMap(({ entry, event }) =>
        callOf(
          {
            event,
            ...(entry.mcpSpan === undefined ? {} : { mcpSpan: entry.mcpSpan }),
            ...(entry.mcp === undefined ? {} : { mcp: entry.mcp }),
          },
          verified,
        ) === null
          ? []
          : [event.id],
      ),
    );
    const kept = prepared.storedPayloads.filter((payload) =>
      calling.has(payload.eventId),
    ).length;
    const spans = call.telemetry?.spans ?? [];
    const logs = call.telemetry?.logs ?? [];
    const unique = {
      events: events.length,
      behaviour: call.behaviour.length,
      fingerprints: call.fingerprints.length,
      spans: spans.length,
      logs: logs.length,
    };
    const count = (key: keyof InsertedItems) => ({
      accepted: unique[key],
      duplicates: prepared.received[key] - unique[key],
    });
    const counts: IngestCounts = {
      events: count('events'),
      behaviour: count('behaviour'),
      fingerprints: count('fingerprints'),
      spans: count('spans'),
      logs: count('logs'),
    };
    const message = workerLedgerRawCall({
      callId: randomUUID(),
      orgId: source.orgId,
      workspaceId: source.workspaceId,
      sourceId: source.sourceId,
      sourceKind: source.kind,
      route,
      receivedAt,
      component: {
        name: call.component.name,
        version: call.component.version,
        surfaces: [...prepared.surfaces],
      },
      preserveSourceSurfaces: call.preserveSourceSurfaces ?? false,
      counts: {
        events: unique.events,
        frameBatches: unique.behaviour,
        fingerprints: unique.fingerprints,
        spanRecords: unique.spans,
        logRecords: unique.logs,
        unknownFields: call.unknownFields + prepared.unkept,
        payloadsDropped: prepared.dropped,
      },
      events: steps.map(({ entry, event }) => ({
        event,
        hashKeyId: entry.hashKeyId,
        ...(entry.performance === undefined
          ? {}
          : { performance: entry.performance }),
        ...(entry.mcpSpan === undefined ? {} : { mcpSpan: entry.mcpSpan }),
        ...(entry.mcp === undefined ? {} : { mcp: entry.mcp }),
      })),
      behaviour: call.behaviour,
      fingerprints: call.fingerprints,
      tab: call.tab ?? '',
      spans,
      logs,
      payloads: {
        kept,
        dropped: prepared.dropped,
        stored: prepared.storedPayloads.map((payload) => ({ ...payload })),
      },
    });
    try {
      await rawEvents.send(message);
    } catch (error: unknown) {
      // Only an answer from SQS or the claim's bucket (or none) is the sender's
      // to retry; a claim that is not this call or a store set up wrong is ours.
      if (
        !(error instanceof RawQueueRequestError) &&
        !(error instanceof BlobBackendError)
      )
        throw error;
      throw failed(error);
    }
    observeEnqueue({
      outcome: 'sent',
      enqueueMs: Math.round(performance.now() - started),
    });
    observeAccepted(counts);
    observeQueued({
      orgId: source.orgId,
      workspaceId: source.workspaceId,
      callId: message.callId,
      route,
      events: unique.events,
    });
    return { ...counts, payloads: { kept, dropped: prepared.dropped } };
  }

  async function prepareCall(
    source: JourneyIngestSource,
    call: IngestCall,
  ): Promise<PreparedCall> {
    const receivedAt = now();
    validateCall(call, receivedAt);
    const isOtlp = call.telemetry !== undefined;
    // Protect both storage paths, including direct callers of prepareCall.
    // A public browser key can never attest the origin of a session.
    const keepSource =
      deps.writeSessionSource === true && source.kind !== 'browser';
    const entries = deduplicate(
      keepSource
        ? call.events
        : call.events.map((entry) => {
            const event = withoutSessionSource(entry.event);
            return event === entry.event ? entry : { ...entry, event };
          }),
      ({ event }) => event.id,
      (first, next) => {
        const held = eventFacts(first.event);
        const sent = eventFacts(next.event);
        const same = isOtlp
          ? sameOtlpResend(held, sent, 'event')
          : isDeepStrictEqual(held, sent);
        if (!same) return false;
        if (
          !isDeepStrictEqual(first.performance, next.performance) ||
          (next.performance?.namespaceId != null &&
            first.hashKeyId !== next.hashKeyId)
        )
          throw new ConflictError(
            'An event was sent with different performance evidence. Send changed evidence under a new event ID.',
          );
        // OTLP compares the event facts and evidence. Auxiliary MCP data
        // comes from the first occurrence of the event.
        if (isOtlp) return true;
        return (
          isDeepStrictEqual(first.mcpSpan, next.mcpSpan) &&
          isDeepStrictEqual(first.mcp, next.mcp) &&
          isDeepStrictEqual(first.payload, next.payload) &&
          (!carriesKeyedHash(first.event) || first.hashKeyId === next.hashKeyId)
        );
      },
      refusedResend,
      isOtlp ? mergeOtlpEntry : undefined,
    );
    const telemetry =
      call.telemetry === undefined
        ? undefined
        : {
            spans: deduplicate(
              call.telemetry.spans,
              spanKey,
              (first, next) => sameOtlpResend(first, next, 'span'),
              refusedTelemetryResend,
              (first, next) =>
                first.model === undefined && next.model !== undefined
                  ? { ...first, model: next.model }
                  : first,
            ),
            logs: deduplicate(
              call.telemetry.logs,
              (log) => log.recordId,
              isDeepStrictEqual,
              refusedTelemetryResend,
            ),
          };
    const unique = {
      ...call,
      events: entries,
      behaviour: deduplicate(call.behaviour, (batch) => batch.id),
      fingerprints: deduplicate(call.fingerprints, (print) => print.id),
      ...(telemetry === undefined ? {} : { telemetry }),
    };
    const received = {
      events: call.events.length,
      behaviour: call.behaviour.length,
      fingerprints: call.fingerprints.length,
      spans: call.telemetry?.spans.length ?? 0,
      logs: call.telemetry?.logs.length ?? 0,
    };
    const grantsByEvent = new Map<string, string | null | ValidationError>();
    // Queue-only capture can use the cached outcomes. The Postgres writer
    // validates against live rows inside its transaction.
    const authorization = source.performanceAuthorization;
    if (authorization !== undefined)
      for (const entry of entries)
        if (entry.performance !== undefined)
          grantsByEvent.set(
            entry.event.id,
            validatePerformanceEvidence(
              entry,
              entry.performance,
              authorization,
            ),
          );
    const sent =
      telemetry === undefined
        ? (call.payloads ?? [])
        : entries.flatMap(({ event, payload }) =>
            payload === undefined ? [] : [{ eventId: event.id, ...payload }],
          );
    // Kept only where an Admin turned capture on; otherwise each part is a
    // field this collector does not keep, and counted as one.
    const sentParts = sent.reduce(
      (parts, part) =>
        parts +
        (part.request === null ? 0 : 1) +
        (part.response === null ? 0 : 1),
      0,
    );
    // Recheck capture on payload-bearing requests before writing to storage.
    // Its opt-in can change while the authenticated source is cached.
    const keepsPayloads =
      sent.length > 0 &&
      (source.performanceAuthorization === undefined
        ? source.payloadCapture
        : await sourceKeepsPayloads(db, source));
    const unkept = keepsPayloads ? 0 : sentParts;
    // Object storage is written before the transaction, never inside it. A
    // failure costs the payloads, never the call: they are counted dropped.
    let storedPayloads: StoredPayload[] = [];
    let dropped = 0;
    if (keepsPayloads) {
      try {
        storedPayloads = await payloadStore.put({
          orgId: source.orgId,
          workspaceId: source.workspaceId,
          at: receivedAt,
          parts: deduplicate(sent, (part) => part.eventId),
          ...(call.signal === undefined ? {} : { signal: call.signal }),
        });
      } catch (error: unknown) {
        if (!(error instanceof PayloadStorageFailedError)) throw error;
        dropped = sent.length;
        reportFailure(error);
      }
    }
    // One window is one workspace, and our clock is the call's arrival.
    const { egress } = call;
    const events: LinkageEvent[] = entries.map(({ event, hashKeyId }) => {
      const stamped =
        egress === undefined
          ? event
          : withAddress(event, egress, call.location ?? null);
      return {
        ...stamped,
        tenant: source.workspaceId,
        observedAt: receivedAt.getTime(),
        hashKeyId: carriesKeyedHash(stamped) ? hashKeyId : null,
      };
    });
    const surfaces = [...new Set(call.component.surfaces)].sort();
    return {
      source,
      call: unique,
      receivedAt,
      events,
      surfaces,
      storedPayloads,
      sentParts,
      unkept,
      dropped,
      received,
      grantsByEvent,
    };
  }

  async function persistCall(prepared: PreparedCall): Promise<PersistedCall> {
    const {
      source,
      call,
      receivedAt,
      events,
      surfaces,
      storedPayloads,
      sentParts,
      unkept,
      dropped,
      received,
    } = prepared;
    const { egress } = call;
    const stored = await db.transaction().execute(async (tx) => {
      // The secret was checked before the body arrived; a workspace deleted
      // or an organization disabled since then takes no more events.
      if (!(await accessContext.shareLiveWorkspace(tx, source)))
        throw unknownSourceError();
      // Capture was on when the secret was checked; an Admin who turned it
      // off while the object was written is obeyed. The object just
      // expires, as one whose transaction failed does.
      const keepsPayloads =
        storedPayloads.length === 0 || (await sourceKeepsPayloads(tx, source));
      const unknownFields =
        call.unknownFields + unkept + (keepsPayloads ? 0 : sentParts);
      const row = await insertIngestCall(tx, {
        ...source,
        componentName: call.component.name,
        componentVersion: call.component.version,
        receivedAt,
        unknownFields,
      });
      const insertedEventIds = await insertEvents(tx, {
        ...source,
        callId: row.id,
        events,
      });
      if (events.length > 0) {
        const held = new Map(
          (
            await findEvents(tx, {
              ...source,
              eventIds: events.map((event) => event.id),
            })
          ).map((stored) => [
            stored.event_id,
            asSent(stored.event, egress !== undefined),
          ]),
        );
        for (const { event } of call.events) {
          const stored = held.get(event.id);
          const sent = eventFacts(event);
          const same =
            call.telemetry === undefined
              ? sameAsSent(stored, sent)
              : sameOtlpResend(stored, sent, 'event');
          if (!same) throw refusedResend();
        }
      }
      const performanceWork = await capturePerformanceFacts(
        tx,
        { ...source, callId: row.id, receivedAt, insertedEventIds },
        call.events,
      );
      const tab = call.tab ?? '';
      const insertedBatchIds = await storeFrames(
        tx,
        { ...source, callId: row.id, tab },
        call.behaviour,
      );
      const insertedFingerprintIds = await storeFingerprints(
        tx,
        { ...source, callId: row.id, tab },
        call.fingerprints,
      );
      const telemetry =
        call.telemetry === undefined
          ? { spans: [], logs: [] }
          : await storeTelemetry(
              tx,
              { ...source, callId: row.id, receivedAt },
              call.telemetry,
            );
      const keptPayloads = await recordAgentToolCalls(tx, {
        orgId: source.orgId,
        workspaceId: source.workspaceId,
        sourceId: source.sourceId,
        callId: row.id,
        receivedAt,
        verified: source.kind !== 'browser',
        steps: call.events.map((entry, index) => {
          const event = events[index];
          if (event === undefined)
            throw new InvariantViolationError(
              'A stamped event is missing for a sent one',
            );
          return {
            event,
            ...(entry.mcpSpan === undefined ? {} : { mcpSpan: entry.mcpSpan }),
            ...(entry.mcp === undefined ? {} : { mcp: entry.mcp }),
          };
        }),
        payloads: keepsPayloads ? storedPayloads : [],
      });
      const inserted: InsertedItems = {
        events: events.filter((event) => insertedEventIds.has(event.id)),
        behaviour: call.behaviour.filter((batch) =>
          insertedBatchIds.has(batch.id),
        ),
        fingerprints: call.fingerprints.filter((print) =>
          insertedFingerprintIds.has(print.id),
        ),
        ...telemetry,
      };
      const count = (key: keyof InsertedItems) => ({
        accepted: inserted[key].length,
        duplicates: received[key] - inserted[key].length,
      });
      const counts: IngestCounts = {
        events: count('events'),
        behaviour: count('behaviour'),
        fingerprints: count('fingerprints'),
        spans: count('spans'),
        logs: count('logs'),
      };
      await recordIngestCounts(tx, {
        ...source,
        callId: row.id,
        ...counts.events,
        frameBatches: counts.behaviour.accepted,
        fingerprints: counts.fingerprints.accepted,
        spanRecords: counts.spans.accepted,
        logRecords: counts.logs.accepted,
        payloadsDropped: dropped,
      });
      // Last, so the source's row is locked only for the commit.
      if (
        !(await touchLiveSource(tx, {
          ...source,
          surfaces: call.preserveSourceSurfaces ? null : surfaces,
          seenAt: receivedAt,
        }))
      )
        throw unknownSourceError();
      return {
        callId: row.id,
        unknownFields,
        performanceWork,
        payloads: { kept: keptPayloads, dropped },
        counts,
        inserted,
      };
    });
    const {
      callId,
      unknownFields,
      performanceWork,
      counts,
      payloads,
      inserted,
    } = stored;
    observeAccepted(counts);
    // After the commit, never inside it. A send that fails or outlasts its
    // wait leaves the call stored and pending, is logged and reported, and
    // the sweep links it.
    if (
      counts.events.accepted > 0 ||
      counts.behaviour.accepted > 0 ||
      counts.spans.accepted > 0 ||
      counts.logs.accepted > 0
    ) {
      observeNotification('attempted');
      try {
        const sent = await sentWithin(
          linkRequests.eventsArrived(
            {
              orgId: source.orgId,
              workspaceId: source.workspaceId,
            },
            performanceWork > 0,
          ),
          LINK_REQUEST_WAIT_MS,
        );
        observeNotification(sent ? 'sent' : 'timed-out');
        if (!sent)
          reportFailure(
            new JourneyLinkRequestNotSentError(
              `a journey ingest call answered after ${String(LINK_REQUEST_WAIT_MS)} ms without hearing that its link request was sent`,
            ),
          );
      } catch (error: unknown) {
        observeNotification('failed');
        reportFailure(
          new JourneyLinkRequestNotSentError(
            'a journey ingest call could not ask for its events to be linked',
            { cause: error },
          ),
        );
      }
    }
    return { callId, unknownFields, counts, payloads, inserted };
  }
}
