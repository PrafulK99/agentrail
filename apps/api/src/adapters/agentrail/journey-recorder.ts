import { randomUUID } from 'node:crypto';
import { RECORDER_SERVICE_NAME } from '../../domain/step-caller.js';
import type { IpLocationLookup } from '../../ports/ip-location.js';

import {
  CONSENT_SESSION_PREFIX,
  MCP_SESSION_PREFIX,
  type IngestEvent,
} from '@agentrail/capture-schema';
import {
  createCollector,
  hashKeyIdOf,
  keyedHash,
  newSpanId,
  newTraceId,
  parseTraceparent,
  type Collector,
} from 'agentrail-core';

import type {
  JourneyRecorder,
  RecordedAuthEvent,
  RecordedPrincipal,
  RecordedRequest,
} from '../../ports/journey-recorder.js';

/**
 * How long after its answer a request's event may take to reach the
 * collector, every try included: as long as the edge gives one.
 */
const SEND_DEADLINE_MS = 25_000;

/** How long one consent or MCP sitting's UTC day bucket runs before the next begins. */
const SESSION_DAY_MS = 24 * 60 * 60 * 1000;

export interface AgentrailJourneyRecorderOptions {
  /** The collector's origin: this API process's own address. */
  readonly endpoint: string;
  /** A server source's secret, in Agentrail's own workspace. */
  readonly secret: string;
  /** That workspace's hash key. */
  readonly hashKey: string;
  /** The commit the API runs, reported as the component's version. */
  readonly version: string;
  /** Told of every call the collector refused or never got. */
  readonly onError: (error: Error) => void;
  readonly fetch?: typeof fetch;
  readonly locateAddress?: IpLocationLookup;
  readonly writeSessionSource?: boolean;
}

/**
 * Agentrail's own API, recorded with the published `agentrail-core` as any
 * customer's Node service would be: one `backend` event per request, its
 * address and the principal's ids hashed with the workspace's key before they leave,
 * sent in calls shared with every other request's event.
 *
 * Every event is a span of its own, so no two steps ever share one. A caller's
 * `traceparent` names its parent: the engine takes that parent as a proof
 * only when it is a span Agentrail's own script or edge recorded.
 */
export function createAgentrailJourneyRecorder(
  options: AgentrailJourneyRecorderOptions,
): JourneyRecorder {
  const instance = randomUUID();
  const hash = (value: string) => keyedHash(options.hashKey, value);
  // Every call names the key its events were hashed with, whose id WebCrypto
  // only gives asynchronously, so the collector is ready from the first send.
  const collector: Promise<Collector> = hashKeyIdOf(options.hashKey).then(
    (hashKeyId) =>
      createCollector({
        endpoint: options.endpoint,
        secret: options.secret,
        component: {
          name: '@agentrail/api',
          version: options.version,
          surfaces: ['http', 'mcp', 'auth'],
          hashKeyId,
        },
        onError: options.onError,
        ...(options.fetch ? { fetch: options.fetch } : {}),
      }),
  );

  /**
   * The request's `session`, which joins its calls as a proof:
   * - For a connected app (`oauth_client`), its consent scoped by UTC day (and
   *   its `Mcp-Session-Id` sitting when present), prefixed with
   *   `CONSENT_SESSION_PREFIX` (`source: 'consent'`). Each UTC day is a session
   *   of its own so long-lived consents still settle.
   * - For anonymous or non-OAuth MCP callers carrying an `Mcp-Session-Id`,
   *   its keyed hash scoped by UTC day (`mcp:<hash>:<day>`, `source: 'mcp'`),
   *   matching the format server SDKs emit.
   */
  async function sessionOf(
    request: RecordedRequest,
  ): Promise<IngestEvent['session']> {
    const { principal } = request;
    const day = String(Math.floor(request.start / SESSION_DAY_MS));
    if (principal?.kind === 'oauth_client') {
      // The id the MCP server issued narrows the day to one sitting. The day
      // stays in the key: it is what caps a connection that never goes idle.
      // Named apart, so no id a client writes can land on a day's own key.
      const sitting =
        request.mcpSessionId === null
          ? day
          : `session:${request.mcpSessionId}:${day}`;
      return {
        id: `${CONSENT_SESSION_PREFIX}${await hash(`${principal.id}:${sitting}`)}`,
        previousId: null,
        ...(options.writeSessionSource ? { source: 'consent' as const } : {}),
      };
    }
    if (request.mcpSessionId !== null) {
      // Authenticated non-OAuth callers scope their sitting key by principal
      // so two distinct principals echoing an unverified header never share a
      // session. Anonymous callers require explicit server issuance/verification
      // so unrelated unauthenticated requests cannot merge by sending one value.
      if (principal !== null) {
        return {
          id: `${MCP_SESSION_PREFIX}${await hash(`${principal.kind}:${principal.id}:session:${request.mcpSessionId}`)}:${day}`,
          previousId: null,
          ...(options.writeSessionSource ? { source: 'mcp' as const } : {}),
        };
      }
      if (request.mcpSessionVerified === true) {
        return {
          id: `${MCP_SESSION_PREFIX}${await hash(request.mcpSessionId)}:${day}`,
          previousId: null,
          ...(options.writeSessionSource ? { source: 'mcp' as const } : {}),
        };
      }
    }
    return null;
  }

  /** A request's principal as the collector takes it, its ids hashed. */
  async function principalOf(
    principal: RecordedPrincipal,
  ): Promise<NonNullable<IngestEvent['principal']>> {
    return {
      kind: principal.kind,
      id: await hash(principal.id),
      actingUserId:
        principal.actingUserId === null
          ? null
          : await hash(principal.actingUserId),
      // An app's id, not a person's: kept as it came. On every connected
      // app's step, null too, since a step without it reads as one stored
      // before it; no other principal changes shape.
      ...(principal.kind === 'oauth_client'
        ? { client: principal.client }
        : {}),
    };
  }

  /**
   * The event as the collector takes it. Built as the engine's own type,
   * which carries the caller facts the published client's type predates;
   * the client sends what it is given, whole.
   */
  async function eventOf(request: RecordedRequest): Promise<IngestEvent> {
    const parent = parseTraceparent(request.traceparent);
    const { principal } = request;
    const session = await sessionOf(request);
    return {
      schemaVersion: 1,
      id: randomUUID(),
      surface: request.surface,
      kind: request.kind,
      start: request.start,
      end: request.end,
      clock: 'backend',
      emittedBy: 'argus',
      // The name a reader tells this recorder's events by.
      resource: {
        serviceName: RECORDER_SERVICE_NAME,
        serviceInstanceId: instance,
      },
      span: {
        traceId: parent?.traceId ?? newTraceId(),
        spanId: newSpanId(),
        parentSpanId: parent?.spanId ?? null,
        kind: 'server',
        publicEntry: true,
        subtreeSpanIds: [],
        links: [],
      },
      session,
      http: {
        method: request.method,
        host: request.host,
        path: request.path,
        status: request.status,
        location: request.location,
        contentType: request.contentType,
        linksOut: [],
        requestBytes: request.requestBytes,
        responseBytes: request.responseBytes,
        tool: request.tool,
      },
      actor: {
        egress: await hash(request.address),
        location: (await options.locateAddress?.(request.address)) ?? null,
        userAgent: request.userAgent,
        client: request.client,
        clientVersion: request.clientVersion,
        protocol: request.protocol,
        accept: request.accept,
        fetchMetadata: request.fetchMetadata,
        // The load balancer's one hop tells the API nothing of the network.
        network: null,
        // The API records the claim and leaves the check to the edge.
        signature:
          request.signature === null
            ? null
            : { ...request.signature, outcome: 'unchecked' },
        verifiedBot: null,
        transport: request.transport,
      },
      principal: principal === null ? null : await principalOf(principal),
      registration: null,
      markers: { served: [], seen: [] },
      content:
        request.content === null
          ? null
          : {
              jsonrpcId: request.content.jsonrpcId,
              isError: request.content.isError,
              errorCode: request.content.errorCode,
              progressToken: request.content.progressToken,
              capabilities:
                request.content.capabilities === null
                  ? null
                  : [...request.content.capabilities],
            },
      redactions: [
        { field: 'actor.egress', reason: 'keyed_hash' },
        ...(principal === null
          ? []
          : [{ field: 'principal.id', reason: 'keyed_hash' }]),
        ...(session === null
          ? []
          : [{ field: 'session.id', reason: 'keyed_hash' }]),
        ...(request.queryDropped
          ? [{ field: 'http.path', reason: 'query_outside_allowlist' }]
          : []),
        ...(request.locationQueryDropped
          ? [{ field: 'http.location', reason: 'query_outside_allowlist' }]
          : []),
        ...(request.content === null
          ? []
          : request.content.notTaken.map((field) => ({
              field: `content.${field}`,
              reason: 'outside_limits',
            }))),
      ],
    };
  }

  /**
   * A WorkOS event as the collector takes it. Its identity and facts come
   * from the event, so a repeated delivery is a duplicate under the same id.
   * The collector retains the first location annotation if a later lookup
   * changes. WorkOS says nothing of a registration's caller or network.
   */
  async function authEventOf(event: RecordedAuthEvent): Promise<IngestEvent> {
    const step = {
      schemaVersion: 1,
      id: await hash(event.id),
      surface: 'auth',
      kind: event.kind,
      start: event.at,
      end: null,
      clock: 'third_party',
      emittedBy: 'argus',
      resource: { serviceName: 'workos', serviceInstanceId: null },
      span: null,
      session: null,
      http: null,
      // WorkOS says nothing of a protocol envelope.
      content: null,
    } as const;
    const actor = {
      egress: null,
      userAgent: null,
      client: null,
      clientVersion: null,
      protocol: null,
      accept: null,
      fetchMetadata: null,
      network: null,
      signature: null,
      verifiedBot: null,
      transport: null,
    };
    if (event.kind === 'session.created') {
      const egress = event.address === null ? null : await hash(event.address);
      return {
        ...step,
        markers: { served: [], seen: [] },
        actor: {
          ...actor,
          egress,
          userAgent: event.userAgent,
          location:
            event.address === null
              ? null
              : ((await options.locateAddress?.(event.address)) ?? null),
        },
        principal: {
          kind: 'user',
          id: await hash(event.userId),
          actingUserId: null,
        },
        registration: null,
        redactions: [
          ...(egress === null
            ? []
            : [{ field: 'actor.egress', reason: 'keyed_hash' }]),
          { field: 'principal.id', reason: 'keyed_hash' },
        ],
      };
    }
    return {
      ...step,
      markers: { served: [], seen: [] },
      actor,
      principal: null,
      registration: {
        id: await hash(event.registration),
        phase: event.phase,
        claimedBy:
          event.claimedBy === null ? null : await hash(event.claimedBy),
      },
      redactions: [
        { field: 'registration.id', reason: 'keyed_hash' },
        ...(event.claimedBy === null
          ? []
          : [{ field: 'registration.claimedBy', reason: 'keyed_hash' }]),
      ],
    };
  }

  return {
    async record(request) {
      const [ready, event] = await Promise.all([collector, eventOf(request)]);
      await ready.send(event, request.end + SEND_DEADLINE_MS);
    },
    async recordAuth(auth) {
      // From now, not from when it happened: WorkOS may deliver it late.
      const deadline = Date.now() + SEND_DEADLINE_MS;
      const [ready, event] = await Promise.all([collector, authEventOf(auth)]);
      await ready.send(event, deadline);
    },
  };
}
