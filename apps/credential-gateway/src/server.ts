import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { Duplex } from 'node:stream';

import { telemetryForProcess, type SpanOptions } from '@agentrail/telemetry';
import type { Logger } from 'pino';

import { allowsProviderPath, pathOf } from './admission/provider-path.js';
import {
  admitPersona,
  admitUsage,
  admitProbe,
  admitRun,
  type RunAdmission,
} from './admission/run-admission.js';
import type { ByokResolver } from './credentials/byok-resolver.js';
import type { ProviderCredentials } from './credentials/provider-credential.js';
import {
  standInFor,
  type ProviderSessions,
} from './credentials/provider-session.js';
import { createCallStop } from './forwarding/call-stop.js';
import {
  forwardRequest,
  type ProviderCallRecord,
} from './forwarding/http-proxy.js';
import type { ProviderEndpoint } from './forwarding/provider-endpoint.js';
import {
  REFUSAL_HOLD_MS,
  type RefusalReason,
} from './forwarding/provider-refusal.js';
import {
  holdThroughRefusals,
  type ObservedRefusal,
} from './forwarding/refusal-hold.js';
import { relayUpgrade } from './forwarding/websocket-proxy.js';
import { reportFailure } from './observability/report.js';
import type { PersonaForwarder } from './persona/persona-forwarder.js';
import type { CallUsage } from './usage/provider-usage.js';
import { reportedUsageSchema } from './usage/reported-usage.js';
import type { UsageSender } from './usage/usage-sender.js';

/**
 * The two ways a container reaches a provider, and the one place a call is
 * recorded.
 *
 * Provider requests must match the method and raw path allowed for the
 * provider on the signed token. The gateway handles probes and Cursor's
 * session exchange locally and relays persona and usage to the control plane.
 */

export interface GatewayServerDependencies {
  readonly secret: string;
  /**
   * Where each provider is, and which header it reads. Injected like the
   * credentials beside it, and for the same reason: composition owns what a
   * provider is, and a stand-in is the only way the failure paths on either
   * transport can be shown at all.
   */
  readonly endpointFor: (provider: string) => ProviderEndpoint | undefined;
  readonly credentials: ProviderCredentials;
  /** Optional per-execution organization BYOK resolver; falls back to platform keys when absent or unconfigured. */
  readonly byok?: ByokResolver;
  /** The sessions this gateway holds for a provider that trades its key. */
  readonly sessions: ProviderSessions;
  readonly headersTimeoutMs: number;
  /**
   * The longest one call is held waiting out a provider's refusals.
   * `REFUSAL_HOLD_MS` unless a test needs it shorter.
   */
  readonly refusalHoldMs?: number;
  /** Where what each call spent, and each refusal, goes: the control plane. */
  readonly usage: UsageSender;
  /** Where the agent's questions to its developer go: the control plane. */
  readonly persona: PersonaForwarder;
  readonly logger: Logger;
  readonly now: () => number;
}

/**
 * The server, and how many calls it has taken and not yet recorded: what a
 * shutdown that runs out of time abandons, each without the log line that
 * would have been its only record. A call held waiting out a refusal is in
 * flight; `stopHolding` ends every such wait, and each forwards its last
 * answer.
 */
export type GatewayServer = Server & {
  readonly callsInFlight: () => number;
  readonly stopHolding: () => void;
};

export function createGatewayServer(
  deps: GatewayServerDependencies,
): GatewayServer {
  const stopping = new AbortController();
  const shutdown = stopping.signal;
  let inFlight = 0;
  const counted = (work: Promise<void>): Promise<void> => {
    inFlight += 1;
    return work.finally(() => {
      inFlight -= 1;
    });
  };

  const server = createServer((request, response) => {
    if (request.url === '/health') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{"status":"ok"}');
      return;
    }
    guard(
      deps,
      counted(handleRequest(deps, shutdown, request, response)),
      () => {
        if (!response.headersSent) {
          response.writeHead(500, { 'content-type': 'application/json' });
        }
        response.end();
      },
    );
  });

  server.on('upgrade', (request: IncomingMessage, client: Duplex, head) => {
    // Node hands the socket over and takes its own error handling with it, so
    // from here the socket is unowned. An unhandled `error` on a Duplex is an
    // uncaught exception, and this process holds the keys every run uses: one
    // container resetting a connection it had just been refused
    // would end every other run's turn mid-stream. Measured, not reasoned
    // about -- a reset after a refusal killed the process; the same reset
    // against the ordinary HTTP path did not, because there Node keeps its own
    // handler.
    client.on('error', () => {
      // Nothing to say and nothing to do: whatever this connection was, it is
      // gone. A refusal has already been logged, and a relay logs its own.
    });
    guard(
      deps,
      counted(handleUpgrade(deps, shutdown, request, client, head)),
      () => {
        client.destroy();
      },
    );
  });

  return Object.assign(server, {
    callsInFlight: () => inFlight,
    stopHolding: () => {
      stopping.abort();
    },
  });
}

/**
 * Where a handler's rejection goes.
 *
 * **This is not a guard against something known; it is what a floated promise
 * requires.** Both handlers are `async`, so a throw anywhere inside one
 * becomes an unhandled rejection, and Node ends the process on those. This
 * service holds the keys every run uses, so ending it ends every concurrent
 * run on every runner host -- which is the opposite of the rule
 * this file is written to, that one fault is one call's.
 *
 * Nothing reaches it today, and that is deliberate rather than lucky: the one
 * trigger that was real -- a provider key ending in a carriage return or a
 * newline, which is what a key file saved with CRLF line endings and several
 * secret stores produce, and which made `https.request` throw as it was
 * constructed -- is refused by configuration now, where the fault actually
 * is. What is left is the next edit inside a handler, and the cost of being
 * ready for it is these lines. What reaches it is a defect of ours, so it is
 * reported as well as logged.
 */
function guard(
  deps: GatewayServerDependencies,
  work: Promise<void>,
  answer: () => void,
): void {
  work.catch((error: unknown) => {
    deps.logger.error({ err: error }, 'a call failed before it was forwarded');
    reportFailure(error, undefined);
    // Both closures are total: the HTTP one fences `writeHead` behind
    // `headersSent` and a `ServerResponse` that has ended emits rather than
    // throws, and `destroy()` on a socket never throws.
    answer();
  });
}

async function handleRequest(
  deps: GatewayServerDependencies,
  shutdown: AbortSignal,
  incoming: IncomingMessage,
  outgoing: ServerResponse,
): Promise<void> {
  const persona = admitPersona({
    secret: deps.secret,
    method: incoming.method,
    url: incoming.url ?? '',
    now: new Date(deps.now()),
  });
  if (persona !== undefined) {
    await forwardPersona(deps, persona, incoming, outgoing);
    return;
  }

  const reported = admitUsage({
    secret: deps.secret,
    method: incoming.method,
    url: incoming.url ?? '',
    now: new Date(deps.now()),
  });
  if (reported !== undefined) {
    await takeReportedUsage(deps, reported, incoming, outgoing);
    return;
  }

  const probe =
    incoming.method === 'GET'
      ? admitProbe({
          secret: deps.secret,
          url: incoming.url ?? '',
          now: new Date(deps.now()),
        })
      : undefined;
  if (probe !== undefined) {
    answerProbe(deps, await routeFor(deps, probe), outgoing);
    return;
  }

  const route = await withSession(
    deps,
    await resolve(deps, incoming, 'http'),
    shutdown,
    (gone) => outgoing.on('close', gone),
  );
  if (route.kind === 'refused') {
    log(deps, route, { transport: 'http', method: incoming.method });
    outgoing.writeHead(route.status, { 'content-type': 'application/json' });
    outgoing.end(`{"error":${JSON.stringify(route.publicMessage)}}`);
    return;
  }

  // The container trading its key for a session. It holds a run token, not
  // a key, and is never given a session: it gets look-alikes of ours, worth
  // nothing anywhere, and this gateway puts the real one on every call after.
  const session = route.endpoint.session;
  if (
    session !== undefined &&
    incoming.method === 'POST' &&
    pathOf(route.admitted.upstreamPath) === session.exchangePath
  ) {
    outgoing.writeHead(200, { 'content-type': 'application/json' });
    outgoing.end(
      JSON.stringify({
        accessToken: standInFor(route.credential),
        refreshToken: standInFor(route.credential),
      }),
    );
    deps.logger.info(
      {
        executionId: route.admitted.executionId,
        provider: route.admitted.provider,
        path: pathOf(route.admitted.upstreamPath),
      },
      'answered a session exchange with stand-ins',
    );
    return;
  }

  await telemetryForProcess().span(forwardSpan(route, 'http'), async () => {
    const call = await forwardRequest({
      incoming,
      outgoing,
      provider: route.admitted.provider,
      endpoint: route.endpoint,
      credential: route.credential,
      upstreamPath: route.admitted.upstreamPath,
      expiresAt: route.admitted.expiresAt,
      headersTimeoutMs: deps.headersTimeoutMs,
      holdMs: deps.refusalHoldMs ?? REFUSAL_HOLD_MS,
      shutdown,
      onRefusal: (refusal) => sendRefusal(deps, route, refusal),
      now: deps.now,
      random: Math.random,
    });

    record(deps, route, {
      transport: 'http',
      method: incoming.method ?? 'GET',
      call,
    });
    // The three come together, read from the same answer.
    if (
      call.usage !== undefined &&
      call.answeredAt !== undefined &&
      call.completed !== undefined
    ) {
      sendUsage(deps, route, call.usage, {
        answeredAt: call.answeredAt,
        completed: call.completed,
      });
    }
  });
}

/**
 * `GET /r/<token>`: an image asking, before it starts its agent, whether this
 * gateway would serve its calls. It gets the answer a call would get -- the
 * signature, the clock, an endpoint and a key -- and no provider is asked
 * anything. A run this gateway cannot serve then never starts an agent that
 * would be blamed for it. The body says why in plain words, for the image to
 * pass on.
 */
function answerProbe(
  deps: GatewayServerDependencies,
  route: Route,
  outgoing: ServerResponse,
): void {
  if (route.kind === 'forward') {
    outgoing.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    outgoing.end('this gateway will serve this run\n');
    return;
  }
  log(deps, route, { transport: 'http', method: 'GET' });
  outgoing.writeHead(route.status, {
    'content-type': 'text/plain; charset=utf-8',
  });
  // A refused token is told only that it was refused: which part failed is a
  // hint to whoever is making them, and the log line above carries it. A
  // provider this gateway cannot serve is not the token's fault, so that
  // answer says what is missing.
  outgoing.end(
    `${route.status === 401 ? 'this gateway refused the run token' : route.reason}\n`,
  );
}

/**
 * `POST /r/<token>/persona`: the agent's question, streamed to the control
 * plane unread, with the execution the token names in a header and this
 * gateway's stamp, and the control plane's answer passed back as it came.
 * Its shape and its size are the control plane's to judge: a proxy, not a
 * filter.
 */
async function forwardPersona(
  deps: GatewayServerDependencies,
  admitted: RunAdmission,
  incoming: IncomingMessage,
  outgoing: ServerResponse,
): Promise<void> {
  if (admitted.kind === 'refused') {
    refuse(deps, refusalFor(admitted.reason), outgoing);
    return;
  }
  const started = deps.now();
  const outcome = await deps.persona.forward({
    executionId: admitted.executionId,
    incoming,
    outgoing,
    expiresAt: admitted.expiresAt,
  });
  const line = {
    executionId: admitted.executionId,
    provider: admitted.provider,
    transport: 'http',
    method: 'POST',
    path: '/persona',
    durationMs: deps.now() - started,
  };
  if (outcome.kind === 'abandoned') {
    deps.logger.info(
      line,
      'a persona question was abandoned before it was answered',
    );
    return;
  }
  if (outcome.kind === 'unreachable') {
    // An answer that broke off has its status on the wire already; the
    // forwarder cut the connection.
    if (!outgoing.headersSent) {
      outgoing.writeHead(502, { 'content-type': 'application/json' });
      outgoing.end(`{"error":${JSON.stringify(outcome.reason)}}`);
    }
    deps.logger.error(
      { ...line, status: outgoing.statusCode, err: outcome.error },
      'a persona question could not be forwarded',
    );
    reportFailure(outcome.error, admitted.executionId);
    return;
  }
  deps.logger.info(
    { ...line, status: outcome.status },
    'forwarded a persona question',
  );
}

/**
 * `POST /r/<token>/usage`: what an image says its agent's turn spent, for an
 * agent whose calls this gateway forwards but cannot read (Cursor). It is
 * sent on as a usage report like one read from an answer, under the turn's
 * own request id, so the image sending it again is counted once. The
 * execution and provider are the token's; the body says only the model and
 * the tokens. It is answered once it is queued for the control plane.
 *
 * Only a Cursor run's token may use it: every other agent's usage is read
 * here from the provider's own answer, and an agent's word must not add to
 * it. It is `completed: false`, so a turn's report never counts as the
 * provider answering after a refusal -- it arrives after the turn, whatever
 * the turn's calls met.
 */
async function takeReportedUsage(
  deps: GatewayServerDependencies,
  admitted: RunAdmission,
  incoming: IncomingMessage,
  outgoing: ServerResponse,
): Promise<void> {
  if (admitted.kind === 'refused') {
    refuse(deps, refusalFor(admitted.reason), outgoing);
    return;
  }
  if (admitted.provider !== 'cursor') {
    incoming.resume();
    deps.logger.warn(
      { executionId: admitted.executionId, provider: admitted.provider },
      'refused a usage report from an agent whose usage this gateway reads',
    );
    outgoing.writeHead(404, { 'content-type': 'application/json' });
    outgoing.end('{"error":"Not Found"}');
    return;
  }
  let text = '';
  incoming.setEncoding('utf8');
  for await (const chunk of incoming) text += String(chunk);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch (error: unknown) {
    if (!(error instanceof SyntaxError)) throw error;
    body = undefined;
  }
  const parsed = reportedUsageSchema.safeParse(body);
  const line = {
    executionId: admitted.executionId,
    provider: admitted.provider,
    transport: 'http',
    method: 'POST',
    path: '/usage',
  };
  if (!parsed.success) {
    deps.logger.warn(
      { ...line, issues: parsed.error.issues },
      'refused a usage report the image sent',
    );
    outgoing.writeHead(400, { 'content-type': 'application/json' });
    outgoing.end('{"error":"Bad Request"}');
    return;
  }
  const { requestId, ...usage } = parsed.data;
  deps.usage.send(
    {
      executionId: admitted.executionId,
      provider: admitted.provider,
      ...usage,
      reasoningTokens: null,
      answeredAt: new Date(deps.now()).toISOString(),
      completed: false,
    },
    requestId,
  );
  deps.logger.info(
    { ...line, model: usage.model },
    'took a usage report the image sent',
  );
  outgoing.writeHead(202);
  outgoing.end();
}

function refuse(
  deps: GatewayServerDependencies,
  route: Extract<Route, { kind: 'refused' }>,
  outgoing: ServerResponse,
): void {
  log(deps, route, { transport: 'http', method: 'POST' });
  outgoing.writeHead(route.status, { 'content-type': 'application/json' });
  outgoing.end(`{"error":${JSON.stringify(route.publicMessage)}}`);
}

async function handleUpgrade(
  deps: GatewayServerDependencies,
  shutdown: AbortSignal,
  incoming: IncomingMessage,
  client: Duplex,
  head: Buffer,
): Promise<void> {
  const route = await withSession(
    deps,
    await resolve(deps, incoming, 'websocket'),
    shutdown,
    (gone) => client.on('close', gone),
  );
  if (route.kind === 'refused') {
    log(deps, route, { transport: 'websocket', method: incoming.method });
    // No socket is left open on a refusal: the agent has to see the answer,
    // and an upgrade that is neither accepted nor closed is one the agent
    // waits on until its own timeout.
    client.end(
      `HTTP/1.1 ${String(route.status)} ${route.publicMessage}\r\nconnection: close\r\n\r\n`,
    );
    return;
  }

  await telemetryForProcess().span(
    forwardSpan(route, 'websocket'),
    async () => {
      const call = await relayUpgrade({
        incoming,
        client,
        head,
        provider: route.admitted.provider,
        endpoint: route.endpoint,
        credential: route.credential,
        upstreamPath: route.admitted.upstreamPath,
        expiresAt: route.admitted.expiresAt,
        headersTimeoutMs: deps.headersTimeoutMs,
        holdMs: deps.refusalHoldMs ?? REFUSAL_HOLD_MS,
        shutdown,
        onRefusal: (refusal) => sendRefusal(deps, route, refusal),
        now: deps.now,
        random: Math.random,
        onUsage: (usage, answeredAt, completed) => {
          sendUsage(deps, route, usage, { answeredAt, completed });
        },
      });

      record(deps, route, { transport: 'websocket', method: 'GET', call });
    },
  );
}

/**
 * Each forwarded call is a transaction of its own, named for its provider:
 * never for its URL, which carries the run token. Its spans are the call to
 * the provider and the usage report to the control plane, which continues
 * the trace there.
 */
function forwardSpan(
  route: Extract<Route, { kind: 'forward' }>,
  transport: 'http' | 'websocket',
): SpanOptions {
  return {
    name: `forward ${route.admitted.provider}`,
    op: 'gateway.forward',
    attributes: {
      provider: route.admitted.provider,
      execution_id: route.admitted.executionId,
      transport,
    },
  };
}

/** What a call spent, for the run its token named. */
function sendUsage(
  deps: GatewayServerDependencies,
  route: Extract<Route, { kind: 'forward' }>,
  usage: CallUsage,
  answer: { readonly answeredAt: Date; readonly completed: boolean },
): void {
  deps.usage.send({
    executionId: route.admitted.executionId,
    provider: route.admitted.provider,
    ...usage,
    answeredAt: answer.answeredAt.toISOString(),
    completed: answer.completed,
  });
}

/**
 * A provider refusing a run's call, for the control plane: resolves once it
 * is taken (or refused, which the sender logs and reports). One read from
 * inside an answer that had begun is never waited out, so it is logged here
 * -- and, when it is no credit or no quota, reported, which only we can fix.
 */
function sendRefusal(
  deps: GatewayServerDependencies,
  route: Extract<Route, { kind: 'forward' }>,
  refusal: ObservedRefusal,
): Promise<void> {
  // Organization BYOK keys belong to one tenant: never pause the global
  // platform provider queue or alert on-call when a customer's key hits a
  // rate limit, quota, or credit exhaustion.
  if (route.source === 'byok') {
    deps.logger.warn(
      {
        executionId: route.admitted.executionId,
        provider: route.admitted.provider,
        status: refusal.status,
        reason: refusal.reason,
        inStream: refusal.inStream,
        byok: true,
      },
      'a provider refused a BYOK call',
    );
    return Promise.resolve();
  }
  if (refusal.inStream) {
    const line = {
      executionId: route.admitted.executionId,
      provider: route.admitted.provider,
      status: refusal.status,
      reason: refusal.reason,
    };
    if (refusal.reason === 'credit' || refusal.reason === 'quota') {
      const refused = new ProviderRefusedError(
        route.admitted.provider,
        refusal.status,
        refusal.reason,
      );
      deps.logger.error(
        { ...line, err: refused },
        'a provider refused a call inside its answer',
      );
      reportRefused(refused, route.admitted.executionId);
    } else {
      deps.logger.warn(line, 'a provider refused a call inside its answer');
    }
  }
  return deps.usage.sendRefusal({
    executionId: route.admitted.executionId,
    provider: route.admitted.provider,
    status: refusal.status,
    reason: refusal.reason,
    at: refusal.at.toISOString(),
    ...(refusal.retryAt === undefined
      ? {}
      : { retryAt: refusal.retryAt.toISOString() }),
  });
}

/** No credit or no quota: grouped by provider and reason, at `error`. */
function reportRefused(
  refused: ProviderRefusedError,
  executionId: string,
): void {
  reportFailure(refused, executionId, {
    group: ['provider-refused', refused.provider, refused.reason],
    tags: { provider: refused.provider, reason: refused.reason },
  });
}

type Route =
  | {
      readonly kind: 'forward';
      readonly source: 'platform' | 'byok';
      readonly admitted: Extract<RunAdmission, { kind: 'admitted' }>;
      readonly endpoint: ProviderEndpoint;
      readonly credential: string;
    }
  | {
      readonly kind: 'refused';
      readonly status: number;
      /** What the caller is told. Never why, which would teach a forger. */
      readonly publicMessage: string;
      /** What the log says, which is the whole reason. */
      readonly reason: string;
      readonly executionId?: string;
      readonly provider?: string;
      readonly path?: string;
    };

function resolve(
  deps: GatewayServerDependencies,
  incoming: IncomingMessage,
  transport: 'http' | 'websocket',
): Promise<Route> {
  const admitted = admitRun({
    secret: deps.secret,
    url: incoming.url ?? '',
    now: new Date(deps.now()),
  });
  if (
    admitted.kind === 'admitted' &&
    !allowsProviderPath({
      provider: admitted.provider,
      method: incoming.method,
      target: admitted.upstreamPath,
      transport,
    })
  ) {
    return Promise.resolve({
      kind: 'refused',
      status: 404,
      publicMessage: 'Not Found',
      reason: 'provider_path_denied',
      executionId: admitted.executionId,
      provider: admitted.provider,
      path: pathOf(admitted.upstreamPath),
    });
  }
  return routeFor(deps, admitted);
}

async function routeFor(
  deps: GatewayServerDependencies,
  admitted: RunAdmission,
): Promise<Route> {
  if (admitted.kind === 'refused') return refusalFor(admitted.reason);

  if (admitted.byokCredentialId !== undefined) {
    if (deps.byok === undefined) {
      return {
        kind: 'refused',
        status: 502,
        publicMessage: 'Bad Gateway',
        reason: 'this gateway is not configured to resolve BYOK credentials',
        executionId: admitted.executionId,
        provider: admitted.provider,
      };
    }
    const resolved = await deps.byok.resolve({
      executionId: admitted.executionId,
      credentialId: admitted.byokCredentialId,
      provider: admitted.provider,
      expiresAt: admitted.expiresAt,
    });
    if (resolved.source === 'byok') {
      const upstreamPath = applyDefaultQueryParams(
        `${resolved.endpoint.pathPrefix ?? ''}${admitted.upstreamPath}`,
        resolved.endpoint.defaultQueryParams,
      );
      return {
        kind: 'forward',
        source: 'byok',
        admitted: { ...admitted, upstreamPath },
        endpoint: resolved.endpoint,
        credential: resolved.credential,
      };
    }
    return {
      kind: 'refused',
      status: 502,
      publicMessage: 'Bad Gateway',
      reason: resolved.reason,
      executionId: admitted.executionId,
      provider: admitted.provider,
    };
  }

  const endpoint = deps.endpointFor(admitted.provider);
  const credential = deps.credentials.forProvider(admitted.provider);
  if (endpoint === undefined || credential === undefined) {
    // A run whose provider this deployment cannot serve. It is a deployment
    // fault, not the container's, so it answers 502 rather than 401: the agent
    // did nothing wrong. The words are in the log line, and in the probe's
    // answer to an image asking before its agent starts.
    return {
      kind: 'refused',
      status: 502,
      publicMessage: 'Bad Gateway',
      reason:
        endpoint === undefined
          ? 'the token names a provider this gateway has no endpoint for'
          : 'the token names a provider this gateway holds no key for',
      executionId: admitted.executionId,
      provider: admitted.provider,
    };
  }

  // The provider's own path from here on: what is forwarded, and what is
  // logged.
  const upstreamPath = `${endpoint.pathPrefix ?? ''}${admitted.upstreamPath}`;
  return {
    kind: 'forward',
    source: 'platform',
    admitted: { ...admitted, upstreamPath },
    endpoint,
    credential,
  };
}

function applyDefaultQueryParams(
  rawPath: string,
  defaults: Readonly<Record<string, string>> | undefined,
): string {
  if (defaults === undefined) return rawPath;
  const entries = Object.entries(defaults);
  if (entries.length === 0) return rawPath;
  const queryStart = rawPath.indexOf('?');
  const pathPart = queryStart === -1 ? rawPath : rawPath.slice(0, queryStart);
  const params = new URLSearchParams(
    queryStart === -1 ? '' : rawPath.slice(queryStart + 1),
  );
  for (const [key, value] of entries) {
    if (!params.has(key)) params.set(key, value);
  }
  const serialized = params.toString();
  return serialized === '' ? pathPart : `${pathPart}?${serialized}`;
}

function refusalFor(
  reason: Extract<RunAdmission, { kind: 'refused' }>['reason'],
): Extract<Route, { kind: 'refused' }> {
  // A path that is not ours was never a credential problem, and saying
  // otherwise would make a misconfigured base URL look like a rejected run.
  // Everything else is one answer with one word, whatever was wrong with the
  // token: a container told which part failed is a container told how to make
  // a better one. The log carries the reason.
  return reason === 'unmounted'
    ? {
        kind: 'refused',
        status: 404,
        publicMessage: 'Not Found',
        reason: 'unmounted',
      }
    : {
        kind: 'refused',
        status: 401,
        publicMessage: 'Unauthorized',
        reason,
      };
}

/**
 * For a provider that trades its key for a session, the route's credential
 * becomes this gateway's session token, which outlives the run's token. A
 * session that cannot be opened is a provider fault on our side of the call,
 * answered as a 502 like a missing key, never as the container's doing.
 *
 * A trade the provider rate-limits is waited out like a call's refusal. The
 * trade in flight is shared by every run that needs one, but each run judges
 * the refusal for itself: it records it against its own execution, and waits
 * under its own token, its own client and the same hold bound -- so one
 * leaving, or its token dying, stops no other.
 */
async function withSession(
  deps: GatewayServerDependencies,
  route: Route,
  shutdown: AbortSignal,
  whenGone: (gone: () => void) => void,
): Promise<Route> {
  if (route.kind === 'refused') return route;
  const session = route.endpoint.session;
  if (session === undefined) return route;
  const stop = createCallStop({
    expiresAt: route.admitted.expiresAt,
    now: deps.now,
    shutdown,
  });
  whenGone(() => {
    stop.halt('client_gone');
  });
  let lastReason = '';
  try {
    const held = await holdThroughRefusals<string>({
      provider: route.admitted.provider,
      stop,
      holdMs: deps.refusalHoldMs ?? REFUSAL_HOLD_MS,
      now: deps.now,
      random: Math.random,
      onRefusal: (refusal) => sendRefusal(deps, route, refusal),
      attempt: async () => {
        const result = await deps.sessions.tokenFor({
          provider: route.admitted.provider,
          endpoint: { ...route.endpoint, session },
          key: route.credential,
          until: route.admitted.expiresAt,
        });
        if (result.kind === 'session') {
          return { kind: 'done', value: result.accessToken };
        }
        lastReason = result.reason;
        return result.kind === 'refused'
          ? // When this run saw it, by its own clock.
            { kind: 'read', answer: { ...result.answer, at: deps.now() } }
          : { kind: 'unanswered', error: result.reason };
      },
      readyToAskAgain: () => Promise.resolve(),
    });
    if (held.kind === 'done') return { ...route, credential: held.value };
    return {
      kind: 'refused',
      status: 502,
      publicMessage: 'Bad Gateway',
      reason: lastReason,
      executionId: route.admitted.executionId,
      provider: route.admitted.provider,
    };
  } finally {
    stop.dispose();
  }
}

/**
 * A provider refused the key this gateway put on a call: ours to fix, never
 * the agent's, since the agent never holds a key.
 */
export class ProviderKeyRefusedError extends Error {
  override readonly name = 'ProviderKeyRefusedError';

  constructor(
    readonly provider: string,
    readonly status: number,
  ) {
    super(
      `forwarding a call to ${provider} failed: it answered ${String(status)} to our key`,
    );
  }
}

/**
 * A provider refused a call for want of credit or quota: only we can fix it,
 * by topping up or raising the quota, and no wait clears it.
 */
export class ProviderRefusedError extends Error {
  override readonly name = 'ProviderRefusedError';

  constructor(
    readonly provider: string,
    readonly status: number,
    readonly reason: RefusalReason,
  ) {
    super(
      `forwarding a call to ${provider} failed: it refused it for want of ${reason === 'credit' ? 'credit' : 'quota'} (${String(status)})`,
    );
  }
}

/**
 * A provider was still rate-limiting or overloaded when this gateway stopped
 * waiting -- its hold bound, or the run's token: capacity is short.
 */
export class ProviderStillRefusingError extends Error {
  override readonly name = 'ProviderStillRefusingError';

  constructor(
    readonly provider: string,
    readonly status: number,
    readonly reason: RefusalReason,
    waitedMs: number,
  ) {
    super(
      `forwarding a call to ${provider} failed: it was still refusing it (${String(status)} ${reason}) after the gateway waited ${String(waitedMs)}ms`,
    );
  }
}

/**
 * A refusal was forwarded before the control plane had taken it: the call
 * ended first. It is still being sent, but the run may be judged before it
 * arrives.
 */
export class RefusalUnacknowledgedError extends Error {
  override readonly name = 'RefusalUnacknowledgedError';

  constructor(readonly provider: string) {
    super(
      `recording a refusal by ${provider} failed: the control plane had not taken it when the call ended`,
    );
  }
}

/**
 * A run this deployment cannot serve: no endpoint or no key for its
 * provider, or a session that could not be opened. Ours to fix, and every
 * call of that run is refused until it is.
 */
export class ProviderNotServedError extends Error {
  override readonly name = 'ProviderNotServedError';

  constructor(
    readonly provider: string | undefined,
    reason: string,
  ) {
    super(`serving a run's provider failed: ${reason}`);
  }
}

function log(
  deps: GatewayServerDependencies,
  route: Extract<Route, { kind: 'refused' }>,
  context: { transport: string; method: string | undefined },
): void {
  const line = {
    ...context,
    status: route.status,
    reason: route.reason,
    ...(route.executionId === undefined
      ? {}
      : { executionId: route.executionId, provider: route.provider }),
    ...(route.path === undefined ? {} : { path: route.path }),
  };
  // A 502 is this deployment's fault; a 401 or 404 is the caller's token.
  if (route.status !== 502) {
    deps.logger.warn(line, 'refused a call');
    return;
  }
  const failure = new ProviderNotServedError(route.provider, route.reason);
  deps.logger.error({ ...line, err: failure }, 'refused a call');
  reportFailure(failure, route.executionId);
}

function record(
  deps: GatewayServerDependencies,
  route: Extract<Route, { kind: 'forward' }>,
  outcome: {
    transport: string;
    method: string;
    call: ProviderCallRecord;
  },
): void {
  const { failure, usageUnreadable, refusal, ...call } = outcome.call;
  const line = {
    executionId: route.admitted.executionId,
    provider: route.admitted.provider,
    transport: outcome.transport,
    method: outcome.method,
    // The provider's own path, never the URL the container sent: that one
    // carries the run token.
    path: pathOf(route.admitted.upstreamPath),
    ...(route.source === 'byok' ? { byok: true } : {}),
    ...call,
    ...(refusal === undefined
      ? {}
      : { refusal: refusal.reason, refusalFinal: refusal.final }),
  };
  if (call.refusalUnacknowledged === true) {
    const unacknowledged = new RefusalUnacknowledgedError(
      route.admitted.provider,
    );
    deps.logger.error(
      { ...line, err: unacknowledged },
      'forwarded a provider refusal the control plane had not taken',
    );
    reportFailure(unacknowledged, route.admitted.executionId);
  }
  if (failure !== undefined) {
    // The provider never answered, or broke off its answer: the agent's call
    // failed and the agent decides whether to try again. One call's fault,
    // never the process's, and nothing a change of ours fixes.
    deps.logger.warn({ ...line, err: failure }, 'a provider call failed');
    return;
  }
  if (call.status === 401 || call.status === 403) {
    if (route.source === 'byok') {
      deps.logger.warn(line, 'a provider refused an organization BYOK key');
      return;
    }
    const refused = new ProviderKeyRefusedError(
      route.admitted.provider,
      call.status,
    );
    deps.logger.error({ ...line, err: refused }, 'a provider refused our key');
    reportFailure(refused, route.admitted.executionId);
    return;
  }
  if (refusal !== undefined && typeof call.status === 'number') {
    if (route.source === 'byok') {
      deps.logger.warn(line, 'forwarded a BYOK provider refusal');
      return;
    }
    if (refusal.final) {
      const refused = new ProviderRefusedError(
        route.admitted.provider,
        call.status,
        refusal.reason,
      );
      deps.logger.error(
        { ...line, err: refused },
        'forwarded a provider refusal only we can fix',
      );
      reportRefused(refused, route.admitted.executionId);
      return;
    }
    if (call.ended === undefined || call.ended === 'token_expired') {
      // It outlasted the hold: the gateway stopped waiting, not the
      // provider refusing. Capacity is short, which is ours to raise.
      const still = new ProviderStillRefusingError(
        route.admitted.provider,
        call.status,
        refusal.reason,
        call.waitedMs,
      );
      deps.logger.warn(
        { ...line, err: still },
        'forwarded a rate limit the gateway stopped waiting out',
      );
      reportFailure(still, route.admitted.executionId, {
        level: 'warning',
        group: ['provider-still-refusing', still.provider, refusal.reason],
        tags: { provider: still.provider, reason: refusal.reason },
      });
      return;
    }
  }
  if (usageUnreadable !== undefined) {
    // Forwarded all the same: what failed was our reading of a copy, and
    // what the call spent is lost.
    deps.logger.error(
      { ...line, err: usageUnreadable },
      'forwarded a provider call whose usage could not be read',
    );
    reportFailure(usageUnreadable, route.admitted.executionId);
    return;
  }
  deps.logger.info(line, 'forwarded a provider call');
}
