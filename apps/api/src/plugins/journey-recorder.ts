import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders, IncomingMessage } from 'node:http';

import {
  ACTOR_LIMITS,
  CAPABILITY_NAME,
  CONTENT_LIMITS,
  HTTP_DISCOVERY,
  SESSION_IDENTIFIED,
  TOOL_NAME,
  headerNamesOf,
} from '@agentrail/capture-schema';
import { parseTraceparent } from 'agentrail-core';
import type {
  FastifyInstance,
  FastifyBaseLogger,
  RawServerDefault,
  RawRequestDefaultExpression,
  RawReplyDefaultExpression,
  FastifyPluginAsync,
  FastifyReply,
  FastifyRequest,
} from 'fastify';
import fastifyPlugin from 'fastify-plugin';

import type {
  BackendJourneyRecorder,
  BackendJourneyScope,
  ShadowJourneyRecorder,
} from '../ports/backend-journey-recorder.js';

import { withCorrelation } from '../observability/correlation.js';
import { installJourneyDrain } from './journey-drain.js';
import type { AuthenticatedPrincipal } from '../ports/external-auth-access-token.js';
import type {
  JourneyRecorder,
  RecordedPrincipal,
  RecordedRequest,
} from '../ports/journey-recorder.js';

declare module 'fastify' {
  interface FastifyRequest {
    journeyBackendScope: BackendJourneyScope | null;
    /**
     * Whether the `tools/call` this request made was answered with a result
     * that said its tool failed. The MCP route sets it from the answer it
     * read; null for every other request, and for an answer with no result.
     */
    mcpIsError: boolean | null;
    /** The code of the JSON-RPC error the MCP route answered with, if one. */
    mcpErrorCode: number | null;
  }
}

/** Install before booting plugins, so framework instrumentation wraps this
 * boundary rather than restoring its older request context inside it. */
export function installJourneyHandlerScope<Logger extends FastifyBaseLogger>(
  app: FastifyInstance<
    RawServerDefault,
    RawRequestDefaultExpression<RawServerDefault>,
    RawReplyDefaultExpression<RawServerDefault>,
    Logger
  >,
): void {
  app.addHook('onRoute', (route) => {
    const handler = route.handler;
    route.handler = function (request, reply) {
      const scope = request.journeyBackendScope;
      return scope === null
        ? handler.call(this, request, reply)
        : scope.run(() => handler.call(this, request, reply));
    };
  });
}

export type JourneyRecorderPluginOptions = (
  | {
      readonly recorder: JourneyRecorder;
      readonly backend?: never;
      readonly shadow?: ShadowJourneyRecorder;
    }
  | {
      readonly backend: BackendJourneyRecorder;
      readonly recorder?: never;
      readonly shadow?: never;
    }
) & {
  /** The MCP server's path (`/mcp`); absent where it does not run. */
  readonly mcpPath?: string;
  /** Our web origins: an unverified call from one is recorded only as a page's anonymous step. */
  readonly appOrigins: readonly string[];
  /** What Agentrail's own servers send to prove a call is not to be recorded. */
  readonly firstPartySecret?: string;
  /** Hosts whose routes are other companies' (the feedback hostname). */
  readonly excludedHosts: readonly string[];
  /** Carries each recording, and is waited for before the API closes. */
  readonly sends: JourneySends;
};

/**
 * What an agent reads before it has a token, outside `/v1`: the discovery
 * files and the descriptions of the API.
 */
const DISCOVERY_PATHS = new Set(['/auth.md', '/openapi.json']);

/**
 * A read of what an agent reads before it has a token, by a caller that
 * sent none: an agent re-reading it with its token is mid-journey.
 */
function isDiscoveryRead(request: FastifyRequest, path: string): boolean {
  return (
    request.method === 'GET' &&
    request.headers.authorization === undefined &&
    (path.startsWith('/.well-known/') || DISCOVERY_PATHS.has(path))
  );
}

function recordedSurface(
  path: string,
  mcpPath: string | undefined,
): RecordedRequest['surface'] | null {
  if (
    mcpPath !== undefined &&
    (path === mcpPath || path.startsWith(`${mcpPath}/`))
  )
    return 'mcp';
  if (
    path.startsWith('/v1/') ||
    path.startsWith('/.well-known/') ||
    DISCOVERY_PATHS.has(path)
  )
    return 'http';
  return null;
}

/**
 * The verified caller a route's authentication left on the request. Routes
 * outside the authenticated scope (`/openapi.json`, the metadata) never get
 * the decorator, so it is read as possibly absent.
 */
function principalOf(request: FastifyRequest): AuthenticatedPrincipal | null {
  const { principal } = request as {
    principal?: AuthenticatedPrincipal | null;
  };
  return principal ?? null;
}

/** An agent's identity as the journey records it; a person's is `personNamedBy`'s. */
function recordedPrincipal(
  principal: AuthenticatedPrincipal,
): RecordedPrincipal | null {
  switch (principal.mode) {
    case 'connected_app':
      // One consent of one app: the same app connected again is another.
      return {
        kind: 'oauth_client',
        id: `${principal.caller.ref}:${principal.externalAuthSessionId}`,
        actingUserId: principal.authority.externalAuthUserId,
        client: principal.caller.ref,
      };
    case 'claimed_agent':
      return {
        kind: 'agent_registration',
        id: principal.caller.ref,
        actingUserId: principal.authority.externalAuthUserId,
        client: null,
      };
    case 'unclaimed_agent':
      return {
        kind: 'agent_registration',
        id: principal.caller.ref,
        actingUserId: null,
        client: null,
      };
    case 'direct_user':
    case 'impersonated_user':
      return null;
  }
}

/**
 * A JSON-RPC method as MCP names them (`tools/list`, `notifications/initialized`).
 * Anything else a client wrote is not taken into the event: one value the
 * collector refuses would refuse every event sent in the same call.
 */
const MCP_METHOD = /^[A-Za-z][A-Za-z0-9_./-]{0,63}$/u;

/** The kind of an MCP request: `tool.call`, `mcp.<method>`, or `mcp.request`. */
export function mcpKindOf(body: unknown): string {
  if (
    typeof body !== 'object' ||
    body === null ||
    !('method' in body) ||
    typeof body.method !== 'string' ||
    !MCP_METHOD.test(body.method)
  )
    return 'mcp.request';
  return body.method === 'tools/call' ? 'tool.call' : `mcp.${body.method}`;
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** The tool a `tools/call` named, where its name is one; never its arguments. */
export function mcpToolOf(body: unknown): string | null {
  const call = recordOf(body);
  if (call?.method !== 'tools/call') return null;
  const name = recordOf(call.params)?.name;
  return typeof name === 'string' && TOOL_NAME.test(name) ? name : null;
}

/**
 * A string the client wrote, cut to what the event carries (the collector's
 * own limit, in code units); null for anything else, for one holding a NUL
 * (which the collector refuses with the whole call, as it refused the
 * request it came in), and for a cut that would leave a string no JSON
 * store takes (one ending in half a surrogate pair, or one the client sent
 * ill-formed).
 */
function clientText(value: unknown, length: number): string | null {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.includes('\u0000')
  )
    return null;
  const cut = value.slice(0, length);
  if (cut.isWellFormed()) return cut;
  const whole = cut.slice(0, -1);
  return whole.length > 0 && whole.isWellFormed() ? whole : null;
}

/** A session id as MCP defines one: visible ASCII, no longer than we keep. */
const MCP_SESSION_ID = /^[\x21-\x7E]{1,128}$/u;

/**
 * What an MCP request's protocol envelope says, within the event's limits
 * (`CONTENT_LIMITS`): its JSON-RPC id, the progress token it asked for, the
 * capability names its client declared (in `_meta` since MCP 2026-07-28, in
 * an `initialize`'s params before), and its answer's `isError`. A value past
 * its limit, or one no store keeps, is not taken, and its field is named.
 */
function mcpContentOf(
  body: unknown,
  isError: boolean | null,
  errorCode: number | null,
): NonNullable<RecordedRequest['content']> {
  const message = recordOf(body);
  const params = recordOf(message?.params);
  const meta = recordOf(params?._meta);
  const id = envelopeText(message?.id, CONTENT_LIMITS.jsonrpcId);
  const token = envelopeText(meta?.progressToken, CONTENT_LIMITS.progressToken);
  const capabilities = capabilityNamesOf(
    meta?.['io.modelcontextprotocol/clientCapabilities'] ??
      (message?.method === 'initialize' ? params?.capabilities : undefined),
  );
  return {
    jsonrpcId: id.value,
    isError,
    errorCode,
    progressToken: token.value,
    capabilities: capabilities.names,
    notTaken: [
      ...(id.taken ? [] : (['jsonrpcId'] as const)),
      ...(token.taken ? [] : (['progressToken'] as const)),
      ...(capabilities.taken ? [] : (['capabilities'] as const)),
    ],
  };
}

/** The JSON-RPC id a request named, as its event's `content` carries it. */
export function mcpJsonRpcIdOf(body: unknown): string | null {
  return envelopeText(recordOf(body)?.id, CONTENT_LIMITS.jsonrpcId).value;
}

/**
 * The top-level names of a capabilities declaration, never their values:
 * none when the request carried no declaration; not all taken when one is
 * no name MCP writes, when there are more than the event takes, or when the
 * declaration is not an object.
 */
function capabilityNamesOf(declared: unknown): {
  names: string[] | null;
  taken: boolean;
} {
  if (declared === undefined || declared === null)
    return { names: null, taken: true };
  const record = recordOf(declared);
  if (record === null) return { names: null, taken: false };
  const all = Object.keys(record);
  const names = all.filter((name) => CAPABILITY_NAME.test(name));
  return {
    names: names.slice(0, CONTENT_LIMITS.capabilities),
    taken:
      names.length === all.length &&
      names.length <= CONTENT_LIMITS.capabilities,
  };
}

/**
 * An envelope value as text: a string as sent, a finite number in decimal.
 * Absent is taken as none. Anything else is not taken: a value past the
 * limit, an empty one, one holding a NUL or ill-formed (which no JSON store
 * keeps), or one that is neither a string nor a number.
 */
function envelopeText(
  value: unknown,
  limit: number,
): { value: string | null; taken: boolean } {
  if (value === undefined || value === null)
    return { value: null, taken: true };
  const text =
    typeof value === 'string'
      ? value
      : typeof value === 'number' && Number.isFinite(value)
        ? String(value)
        : null;
  return text === null ||
    text.length === 0 ||
    text.length > limit ||
    text.includes('\u0000') ||
    !text.isWellFormed()
    ? { value: null, taken: false }
    : { value: text, taken: true };
}

/**
 * What an MCP request says of its client: its `clientInfo` name and
 * version, sent in `_meta` on each request since MCP 2026-07-28 and in the
 * params of an `initialize` before, and the protocol version, from the
 * header or `_meta`. Every value is the client's own word, cut to length.
 */
function mcpClientOf(
  body: unknown,
  protocolHeader: string | undefined,
): { name: string | null; version: string | null; protocol: string | null } {
  const params = recordOf(recordOf(body)?.params);
  const meta = recordOf(params?._meta);
  const info =
    recordOf(meta?.['io.modelcontextprotocol/clientInfo']) ??
    recordOf(params?.clientInfo);
  return {
    name: clientText(info?.name, ACTOR_LIMITS.clientText),
    version: clientText(info?.version, ACTOR_LIMITS.clientText),
    protocol:
      clientText(protocolHeader, ACTOR_LIMITS.protocol) ??
      clientText(
        meta?.['io.modelcontextprotocol/protocolVersion'],
        ACTOR_LIMITS.protocol,
      ) ??
      clientText(params?.protocolVersion, ACTOR_LIMITS.protocol),
  };
}

/** The first HTTPS URL a `Signature-Agent` header quotes, in its dictionary form (`sig="https://…"`) or bare. */
const SIGNATURE_AGENT_URL = /"(https:\/\/[^"\\]+)"/u;
/** The key id a `Signature-Input` names. */
const SIGNATURE_KEY_ID = /;keyid="([^"\\]+)"/u;

/**
 * The Web Bot Auth claim a request carries, as a claim: the API does not
 * fetch the agent's keys to check it (that is the edge adapter's work,
 * agentrail-js), so a signature is recorded with what it named and
 * nothing else.
 */
function signatureClaimOf(
  agent: string | undefined,
  input: string | undefined,
): RecordedRequest['signature'] {
  if (agent === undefined) return null;
  const url = SIGNATURE_AGENT_URL.exec(agent)?.[1] ?? agent.trim();
  if (url.length === 0) return null;
  return {
    agent: url.slice(0, ACTOR_LIMITS.agent),
    keyId:
      input === undefined
        ? null
        : (SIGNATURE_KEY_ID.exec(input)?.[1]?.slice(0, ACTOR_LIMITS.keyId) ??
          null),
  };
}

/** `Sec-Fetch-Site`, `-Mode` and `-Dest` together, as a browser sends all three. */
function fetchMetadataOf(
  headers: FastifyRequest['headers'],
): RecordedRequest['fetchMetadata'] {
  const site = clientText(
    headers['sec-fetch-site'],
    ACTOR_LIMITS.fetchMetadata,
  );
  const mode = clientText(
    headers['sec-fetch-mode'],
    ACTOR_LIMITS.fetchMetadata,
  );
  const dest = clientText(
    headers['sec-fetch-dest'],
    ACTOR_LIMITS.fetchMetadata,
  );
  return site === null || mode === null || dest === null
    ? null
    : { site, mode, dest };
}

function headerText(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function headerOf(reply: FastifyReply, name: string): string | null {
  const value = reply.getHeader(name);
  return typeof value === 'string' ? value : null;
}

/** A `Content-Length` as a count; null for anything that is not one. */
function byteCountOf(value: unknown): number | null {
  const count = Number(value);
  return (typeof value === 'string' || typeof value === 'number') &&
    value !== '' &&
    Number.isSafeInteger(count) &&
    count >= 0
    ? count
    : null;
}

/**
 * The body a request carried: its `Content-Length`; none at all with neither
 * that nor a `Transfer-Encoding`, as HTTP has it; not known when chunked.
 */
function requestBytesOf(headers: FastifyRequest['headers']): number | null {
  const length = headers['content-length'];
  if (length !== undefined) return byteCountOf(length);
  return headers['transfer-encoding'] === undefined ? 0 : null;
}

/**
 * How a request's HTTP library wrote it, from the socket's raw headers and
 * their parsed values: its `Accept`, its header names and its
 * `Accept-Encoding`. A server SDK sends the same facts on its MCP spans
 * (`journey-ingest/otlp-mcp.ts`), and the two must read one request alike.
 */
export function recordedWire(
  rawHeaders: readonly string[],
  headers: IncomingHttpHeaders,
): Pick<RecordedRequest, 'accept' | 'transport'> {
  const headerNames = headerNamesOf(rawHeaders);
  return {
    accept: clientText(headerText(headers.accept), ACTOR_LIMITS.accept),
    transport:
      headerNames === null
        ? null
        : {
            headerNames,
            acceptEncoding: clientText(
              headerText(headers['accept-encoding']),
              ACTOR_LIMITS.acceptEncoding,
            ),
          },
  };
}

/** A redirect's target without its query or fragment, and whether it had a query. */
function recordedLocation(location: string | null): {
  location: string | null;
  queryDropped: boolean;
} {
  if (location === null) return { location: null, queryDropped: false };
  const cut = location.search(/[?#]/);
  return cut === -1
    ? { location, queryDropped: false }
    : {
        location: location.slice(0, cut),
        queryDropped: location[cut] === '?',
      };
}

function sha256(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

/**
 * Whether the request proves it comes from one of Agentrail's own servers.
 * Only the secret does: all else about a call a visitor can write. Compared
 * over digests, so the time it takes says nothing of the secret's length.
 */
function isFirstParty(
  headers: IncomingHttpHeaders,
  secret: string | undefined,
): boolean {
  const sent = headerText(headers['agentrail-first-party']);
  return (
    sent !== undefined &&
    secret !== undefined &&
    timingSafeEqual(sha256(sent), sha256(secret))
  );
}

/**
 * Whether a call from one of our own pages is that page's anonymous step: it
 * carries the trace our script set, so the journey can join it to the page,
 * and no token at all. A token the API refused is still a signed-in person's
 * (a session that ran out), and such a call is not recorded.
 */
function isAnonymousPageStep(headers: IncomingHttpHeaders): boolean {
  return (
    headers.authorization === undefined &&
    parseTraceparent(headerText(headers.traceparent) ?? null) !== null
  );
}

/** Whether a call comes from one of our own pages and is not that page's anonymous step. */
function isOwnPageCall(
  headers: IncomingHttpHeaders,
  options: JourneyRecorderPluginOptions,
): boolean {
  const { origin } = headers;
  return (
    origin !== undefined &&
    options.appOrigins.includes(origin) &&
    !isAnonymousPageStep(headers)
  );
}

/**
 * The person a call names, when it is a signed-in person's own call from
 * their page, carrying the trace our script set, whatever its method and
 * path. The browser cannot say whose session it is, since a public key can
 * claim anyone, and WorkOS's sign-in names no session of ours: this is the
 * step that says both, joined to its page by that trace. An operator signed
 * in as someone is not that person.
 */
function personNamedBy(
  request: FastifyRequest,
  verified: AuthenticatedPrincipal,
): string | null {
  return verified.mode === 'direct_user' &&
    parseTraceparent(headerText(request.headers.traceparent) ?? null) !== null
    ? verified.authority.externalAuthUserId
    : null;
}

/** A call the journey records: on a recorded path, by an agent or no one known. */
interface RecordedCall {
  readonly surface: RecordedRequest['surface'];
  readonly host: string;
  readonly path: string;
  readonly query: string | undefined;
  readonly verified: AuthenticatedPrincipal | null;
  readonly principal: RecordedPrincipal | null;
  /** A signed-in person's call from their page: a step only the first time it was answered on that page. */
  readonly identifies: boolean;
}

/**
 * What a call says of itself before anyone verified it, when the journey may
 * record it: a recorded path, not a preflight, not on an excluded host, and
 * not made by a server that proves it is Agentrail's.
 */
function arrivingCall(
  url: string,
  method: string,
  headers: IncomingHttpHeaders,
  options: JourneyRecorderPluginOptions,
): Pick<RecordedCall, 'surface' | 'host' | 'path' | 'query'> | null {
  const [path = '', query] = url.split('?', 2);
  const surface = recordedSurface(path, options.mcpPath);
  // `request.host` would take a forwarded host any client may write.
  const { host } = headers;
  return surface === null ||
    method === 'OPTIONS' ||
    host === undefined ||
    host === '' ||
    options.excludedHosts.includes(host) ||
    isFirstParty(headers, options.firstPartySecret)
    ? null
    : { surface, host, path, query };
}

/**
 * Whether the Node SDK records a request as it arrives, before
 * authentication: what `recordedCall` decides without the verified caller.
 * A call with a token is taken, a person's too, since only its verification
 * would say whose it is; one with none from our own pages is not, unless it
 * is that page's anonymous step.
 */
function recordedOnArrival(
  request: IncomingMessage,
  options: JourneyRecorderPluginOptions,
): boolean {
  const { url, method, headers } = request;
  return (
    url !== undefined &&
    method !== undefined &&
    arrivingCall(url, method, headers, options) !== null &&
    (headers.authorization !== undefined || !isOwnPageCall(headers, options))
  );
}

/**
 * The call, when the journey records it: one `arrivingCall` takes, made
 * neither by a person signed in, unless it is a call that names their
 * session, nor unverified from one of our own pages unless it is that page's
 * anonymous step.
 */
function recordedCall(
  request: FastifyRequest,
  options: JourneyRecorderPluginOptions,
): RecordedCall | null {
  const call = arrivingCall(
    request.url,
    request.method,
    request.headers,
    options,
  );
  if (call === null) return null;
  const verified = principalOf(request);
  if (verified === null)
    return isOwnPageCall(request.headers, options)
      ? null
      : { ...call, verified, principal: null, identifies: false };
  const principal = recordedPrincipal(verified);
  if (principal !== null)
    return { ...call, verified, principal, identifies: false };
  const person = personNamedBy(request, verified);
  return person === null
    ? null
    : {
        ...call,
        verified,
        principal: {
          kind: 'user',
          id: person,
          actingUserId: null,
          client: null,
        },
        identifies: true,
      };
}

/** The request as the recorder takes it, once its answer has ended. */
function recordedRequest(
  call: RecordedCall,
  request: FastifyRequest,
  reply: FastifyReply,
  end: number,
): RecordedRequest {
  const location = recordedLocation(headerOf(reply, 'location'));
  const { traceparent } = request.headers;
  const wire = recordedWire(request.raw.rawHeaders, request.headers);
  const mcpClient =
    call.surface === 'mcp'
      ? mcpClientOf(
          request.body,
          headerText(request.headers['mcp-protocol-version']),
        )
      : { name: null, version: null, protocol: null };
  return {
    start: end - reply.elapsedTime,
    end,
    surface: call.surface,
    kind:
      call.surface === 'mcp'
        ? mcpKindOf(request.body)
        : call.identifies
          ? SESSION_IDENTIFIED
          : isDiscoveryRead(request, call.path)
            ? HTTP_DISCOVERY
            : 'http.request',
    method: request.method,
    host: call.host,
    path: call.path,
    queryDropped: call.query !== undefined && call.query !== '',
    status: reply.statusCode,
    location: location.location,
    locationQueryDropped: location.queryDropped,
    contentType: headerOf(reply, 'content-type'),
    requestBytes: requestBytesOf(request.headers),
    // Fastify writes it for every body it was handed whole, and a stream has
    // one where its route set it. A HEAD's names the body a GET would carry.
    responseBytes:
      request.method === 'HEAD'
        ? 0
        : byteCountOf(reply.getHeader('content-length')),
    tool: call.surface === 'mcp' ? mcpToolOf(request.body) : null,
    traceparent: typeof traceparent === 'string' ? traceparent : null,
    address: request.ip,
    userAgent: request.headers['user-agent'] ?? null,
    // What the client calls itself, a connected app's too: the client id
    // its consent checked is the principal's, and no name.
    client: mcpClient.name,
    clientVersion: mcpClient.version,
    protocol: mcpClient.protocol,
    accept: wire.accept,
    fetchMetadata: fetchMetadataOf(request.headers),
    signature: signatureClaimOf(
      headerText(request.headers['signature-agent']),
      headerText(request.headers['signature-input']),
    ),
    transport: wire.transport,
    principal: call.principal,
    ...mcpSessionOf(call, request, reply),
    content:
      call.surface === 'mcp'
        ? mcpContentOf(request.body, request.mcpIsError, request.mcpErrorCode)
        : null,
  };
}

/**
 * The sitting an MCP request belongs to: the id its answer issued (which the
 * server verified by minting it), or the id an authenticated caller sent back.
 * An unauthenticated request carrying an unverified client header gets none so
 * unrelated anonymous callers cannot merge by sending the same header value.
 */
function mcpSessionOf(
  call: RecordedCall,
  request: FastifyRequest,
  reply: FastifyReply,
): {
  readonly mcpSessionId: string | null;
  readonly mcpSessionVerified: boolean;
} {
  if (call.surface !== 'mcp')
    return { mcpSessionId: null, mcpSessionVerified: false };
  const issued = headerOf(reply, 'mcp-session-id');
  if (issued !== null && MCP_SESSION_ID.test(issued))
    return { mcpSessionId: issued, mcpSessionVerified: true };
  if (call.principal === null)
    return { mcpSessionId: null, mcpSessionVerified: false };
  const echoed = headerText(request.headers['mcp-session-id']);
  return echoed !== undefined && MCP_SESSION_ID.test(echoed)
    ? { mcpSessionId: echoed, mcpSessionVerified: false }
    : { mcpSessionId: null, mcpSessionVerified: false };
}

/** Whether a call was answered with what it asked for. */
function answered(status: number): boolean {
  return status >= 200 && status < 300;
}

/**
 * How many pages' traces one API process remembers. A page forgotten sooner
 * is named again, which costs one step.
 */
const NAMED_PAGES_KEPT = 10_000;

/**
 * Whether this is the first answered call to name its person on its page's
 * trace. One step per page says all a step has to say, and a page that polls
 * the API would otherwise add one every few seconds: past the trace's bound
 * every link of that trace downgrades, and the steps go with them. Kept per
 * process, so a page served by two is named twice, which is harmless.
 */
function firstNamingOfPage(
  named: Map<string, true>,
  request: FastifyRequest,
  call: RecordedCall,
): boolean {
  const trace = parseTraceparent(
    headerText(request.headers.traceparent) ?? null,
  )?.traceId;
  const page = `${call.principal?.id ?? ''}:${trace ?? ''}`;
  if (named.has(page)) return false;
  named.set(page, true);
  const oldest = named.keys().next();
  if (named.size > NAMED_PAGES_KEPT && oldest.done !== true)
    named.delete(oldest.value);
  return true;
}

/** Recordings that outlive what caused them. */
export interface JourneySends {
  /**
   * Starts one recording and returns at once: nothing that calls this waits
   * for it, and one that fails is reported, never thrown.
   */
  send(recording: () => Promise<void>): void;
  /** Resolves once every recording under way has ended. */
  drained(): Promise<void>;
}

export function createJourneySends(
  reportFailure: (error: Error) => void,
): JourneySends {
  const pending = new Set<Promise<void>>();
  return {
    send(recording) {
      // Outside this request's ids: the call that carries its event carries
      // other requests' too, and a report of that call names none of them.
      const sent = withCorrelation({}, recording)
        .catch((error: unknown) => {
          reportFailure(
            new JourneyRecordingFailedError(
              'Recording a step to the journeys failed',
              { cause: error },
            ),
          );
        })
        .finally(() => {
          pending.delete(sent);
        });
      pending.add(sent);
    },
    async drained() {
      await Promise.all(pending);
    },
  };
}

/**
 * What Agentrail's own API answered that an agent may have asked, sent to
 * Agentrail's own journeys after the answer:
 * the MCP server, the discovery files, and `/v1` unless a person signed in
 * to the web app or one of Agentrail's own servers made the call, but for the
 * call that names a signed-in session. Nothing
 * else is recorded: not the collector's own routes, the workers', the admin
 * panel's, webhooks or probes, and not the feedback hostname's, whose callers
 * are other companies' agents.
 *
 * The send is never awaited by the request (`JourneySends`), and the API
 * waits for those still under way before it closes.
 */
const registerJourneyRecorder: FastifyPluginAsync<
  JourneyRecorderPluginOptions
> = (app, options) => {
  app.decorateRequest('mcpIsError', null);
  app.decorateRequest('mcpErrorCode', null);
  const namedPages = new Map<string, true>();
  const backend = options.backend ?? options.shadow;
  let closing: Promise<void> | undefined;
  const stopCapture = () =>
    (closing ??= (async () => {
      await options.sends.drained();
      await backend?.shutdown();
    })());
  const refused =
    options.shadow === undefined
      ? undefined
      : installJourneyDrain(app, stopCapture);
  // The call that carries a request's event carries other requests' too:
  // none of it is that request's backend capture.
  const send = (recording: () => Promise<void>) => {
    if (backend === undefined) options.sends.send(recording);
    else
      backend.outsideCapture(() => {
        options.sends.send(recording);
      });
  };
  const attempted = new WeakSet<FastifyRequest>();
  function startBackend(
    request: FastifyRequest,
  ): BackendJourneyScope | undefined {
    if (backend === undefined || attempted.has(request)) return undefined;
    attempted.add(request);
    const call = recordedCall(request, options);
    // A person's step is the recorder's: the backend names only an agent.
    return backend.begin({
      raw: request.raw,
      principal: call === null || call.identifies ? null : call.principal,
    });
  }
  if (backend !== undefined) {
    // The SDK records a request as it arrives, before any route runs.
    backend.recordArrivals((request) => recordedOnArrival(request, options));
    // Append after each route's authentication preHandlers, so the policy sees its verified principal.
    app.addHook('onRoute', (route) => {
      const before =
        route.preHandler === undefined
          ? []
          : Array.isArray(route.preHandler)
            ? route.preHandler
            : [route.preHandler];
      route.preHandler = [
        ...before,
        (request, _reply, done) => {
          // Only the handler's MCP tools are the request's own steps.
          request.journeyBackendScope = startBackend(request) ?? null;
          done();
        },
      ];
    });
  }

  app.addHook('onResponse', (request, reply, done) => {
    if (refused?.has(request)) {
      done();
      return;
    }
    const end = Date.now();
    // A refusal before the appended hook still names the agent it verified.
    startBackend(request);
    const recorder = options.recorder;
    if (recorder === undefined) {
      done();
      return;
    }
    const call = recordedCall(request, options);
    // A refused call names nobody, whatever its token said.
    if (
      call !== null &&
      (!call.identifies ||
        (answered(reply.statusCode) &&
          firstNamingOfPage(namedPages, request, call)))
    ) {
      const recorded = recordedRequest(call, request, reply, end);
      send(() => recorder.record(recorded));
    }
    done();
  });

  app.addHook('onClose', stopCapture);
  return Promise.resolve();
};

/**
 * Building or sending a step's event failed in a way the collector client
 * does not answer itself: a fault, reported with its cause.
 */
export class JourneyRecordingFailedError extends Error {
  override readonly name = 'JourneyRecordingFailedError';
}

export const journeyRecorderPlugin = fastifyPlugin(registerJourneyRecorder, {
  name: 'journey-recorder',
});
