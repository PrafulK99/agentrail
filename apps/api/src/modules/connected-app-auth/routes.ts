import type { IncomingMessage } from 'node:http';

import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type {
  FastifyPluginAsync,
  FastifyReply,
  FastifyRequest,
  HTTPMethods,
} from 'fastify';
import { z } from 'zod';

import { identityContextOf } from '../../plugins/authentication.js';
import { refusalOf } from '../../plugins/request-text.js';
import {
  type ConnectedAppAuthServer,
  DEVICE_CODE_GRANT,
  MCP_SCOPE,
  SIGN_IN_PATHS,
  SIGN_IN_ROUTES,
} from '../../ports/connected-app-auth-server.js';
import {
  connectApproveRequestSchema,
  connectFinishSchema,
  connectRequestParamsSchema,
  connectRequestSchema,
} from './schema.js';
import type { ConnectService } from './service.js';
import type { AccountObserver } from '../../ports/account-observer.js';
import {
  readTicket,
  type TicketOutcome,
  TicketRefusedError,
} from './ticket.js';

declare module 'fastify' {
  interface FastifyContextConfig {
    /** `@fastify/cors` leaves a route with `false` to answer CORS itself. */
    cors?: false;
  }
}

/**
 * The sign-in server's routes: the library's own paths and the bounce and finish around the approval,
 * on the MCP host only; and the approval page's routes, for a signed-in
 * person, on the API host.
 */

/** The library reads at most this much of a request body itself. */
const BODY_LIMIT = 56 * 1024;
const ALL_METHODS: HTTPMethods[] = [
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'DELETE',
  'OPTIONS',
];

/** Per address, as the MCP TypeScript SDK and RFC 8628 §5.1 set them. */
const RATE_LIMITS: readonly {
  readonly methods: readonly HTTPMethods[];
  readonly path: string;
  readonly max: number;
  readonly timeWindow: string;
}[] = [
  {
    methods: ['POST'],
    path: SIGN_IN_ROUTES.registration,
    max: 20,
    timeWindow: '1 hour',
  },
  // HEAD runs the whole authorization too, so it counts with GET.
  {
    methods: ['GET', 'HEAD'],
    path: SIGN_IN_ROUTES.authorization,
    max: 100,
    timeWindow: '15 minutes',
  },
  {
    methods: ['POST'],
    path: SIGN_IN_ROUTES.revocation,
    max: 50,
    timeWindow: '15 minutes',
  },
  {
    methods: ['POST'],
    path: SIGN_IN_ROUTES.device_authorization,
    max: 50,
    timeWindow: '15 minutes',
  },
  {
    methods: ['POST'],
    path: SIGN_IN_ROUTES.code_verification,
    max: 10,
    timeWindow: '10 minutes',
  },
];

const interactionParamsSchema = z
  .object({ uid: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/u) })
  .strict();
const finishQuerySchema = z
  .object({ ticket: z.string().min(1).max(4_096) })
  .strict();

export interface SignInServerRoutesOptions {
  readonly server: ConnectedAppAuthServer;
  /** The MCP server's host: the only one these routes answer on. */
  readonly mcpHost: string;
  /** Where the approval page lives. */
  readonly webAppUrl: string;
  readonly ticketKey: Buffer;
  readonly now: () => Date;
}

type RawRequest = IncomingMessage & { body?: Buffer };

function isForm(request: FastifyRequest): boolean {
  return (
    request.headers['content-type']
      ?.toLowerCase()
      .startsWith('application/x-www-form-urlencoded') === true
  );
}

/** An OAuth error answer (RFC 6749 §5.2), as the library writes its own. */
function sendOAuthError(
  reply: FastifyReply,
  error: string,
  description: string,
): void {
  reply.hijack();
  reply.raw.writeHead(400, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  reply.raw.end(JSON.stringify({ error, error_description: description }));
}

/**
 * What PostgreSQL cannot store (a NUL, half a surrogate pair), in the query
 * or the body the library would save: refused here, as request-text refuses it
 * on every other route, which skips a body read as bytes.
 */
function textRefusalOf(
  raw: RawRequest,
  body: Buffer | undefined,
  form: boolean,
): string | null {
  const query = new URL(raw.url ?? '/', 'http://sign-in.invalid').searchParams;
  const fromQuery = refusalOf(Object.fromEntries(query));
  if (fromQuery !== null || body === undefined) return fromQuery;
  const text = body.toString('utf8');
  if (form) return refusalOf(Object.fromEntries(new URLSearchParams(text)));
  try {
    return refusalOf(JSON.parse(text));
  } catch (error) {
    // Not JSON: the library answers that itself.
    if (error instanceof SyntaxError) return refusalOf(text);
    throw error;
  }
}

/** The library's paths, the bounce and the finish: on the MCP host only. */
export const signInServerRoutes: FastifyPluginAsync<
  SignInServerRoutesOptions
> = (app, options) => {
  const { server } = options;
  const constraints = { host: options.mcpHost };

  // The library reads its own bodies. Each is read here as bytes and handed
  // over as the request's body, which the library takes once the stream has
  // been read (lib/shared/selective_body.js).
  app.removeAllContentTypeParsers();
  app.addContentTypeParser(
    '*',
    { parseAs: 'buffer', bodyLimit: BODY_LIMIT },
    (_request, body, done) => {
      done(null, body);
    },
  );

  async function handOver(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<void> {
    const raw = request.raw as RawRequest;
    // With proxy trust on, Koa would build the library's URLs from this
    // header, which the client controls.
    delete raw.headers['x-forwarded-host'];
    const path = request.routeOptions.url;
    let body = Buffer.isBuffer(request.body) ? request.body : undefined;
    const refusal = textRefusalOf(raw, body, isForm(request));
    if (refusal !== null) {
      sendOAuthError(reply, 'invalid_request', refusal);
      return;
    }

    // The library refuses to finish a sign-in that asked for no scope; a
    // host that sends none gets the MCP servers' one.
    if (request.method === 'GET' && path === SIGN_IN_ROUTES.authorization) {
      const url = new URL(raw.url ?? '/', 'http://sign-in.invalid');
      if (!url.searchParams.has('scope')) {
        url.searchParams.set('scope', MCP_SCOPE);
        raw.url = `${url.pathname}${url.search}`;
      }
    }
    if (request.method === 'POST' && body !== undefined && isForm(request)) {
      const form = new URLSearchParams(body.toString('utf8'));
      if (path === SIGN_IN_ROUTES.device_authorization && !form.has('scope')) {
        form.set('scope', MCP_SCOPE);
        body = Buffer.from(form.toString());
        raw.headers['content-length'] = String(body.length);
      }
      // RFC 8628 §3.5: the library never paces a device sign-in's polling.
      const deviceCode = form.get('device_code');
      if (
        path === SIGN_IN_ROUTES.token &&
        form.get('grant_type') === DEVICE_CODE_GRANT &&
        deviceCode !== null &&
        (await server.devicePoll(deviceCode)) === 'too_soon'
      ) {
        // An OAuth error, not the API's error envelope.
        sendOAuthError(
          reply,
          'slow_down',
          'Polling too often. Wait the interval, plus five seconds, between requests.',
        );
        return;
      }
    }
    if (body !== undefined) raw.body = body;
    reply.hijack();
    await server.handle(raw, reply.raw);
  }

  for (const path of SIGN_IN_PATHS) {
    const limited = RATE_LIMITS.filter((limit) => limit.path === path);
    const unlimitedMethods = ALL_METHODS.filter(
      (method) => !limited.some((limit) => limit.methods.includes(method)),
    );
    app.route({
      method: unlimitedMethods,
      url: path,
      constraints,
      config: { cors: false },
      schema: { hide: true },
      handler: handOver,
    });
    for (const limit of limited) {
      const onRequest = app.rateLimit({
        max: limit.max,
        timeWindow: limit.timeWindow,
        keyGenerator: (request) => `sign-in:${limit.path}:${request.ip}`,
      });
      app.route({
        method: [...limit.methods],
        url: path,
        constraints,
        config: { cors: false },
        schema: { hide: true },
        onRequest,
        handler: handOver,
      });
    }
  }

  function errorReply(reply: FastifyReply, message: string) {
    return reply
      .code(400)
      .type('text/html; charset=utf-8')
      .header('cache-control', 'no-store')
      .send(server.errorPage(message));
  }

  // The library sends the browser here; it goes on to the approval page.
  app.get(
    '/oauth/interaction/:uid',
    { constraints, schema: { hide: true } },
    async (request, reply) => {
      const params = interactionParamsSchema.safeParse(request.params);
      if (!params.success)
        return errorReply(reply, 'This sign-in link is not valid.');
      const pending = await server.interactionOf(request.raw, reply.raw);
      if (pending?.uid !== params.data.uid) {
        return errorReply(
          reply,
          'This sign-in was started in another browser or has ended.',
        );
      }
      const approval = new URL('/connect', options.webAppUrl);
      approval.searchParams.set('request', params.data.uid);
      return reply
        .header('cache-control', 'no-store')
        .redirect(approval.href, 303);
    },
  );

  // Back from the approval page with its signed answer: the library finishes
  // the sign-in this browser's cookie names, and only that one.
  app.get(
    '/oauth/interaction/:uid/finish',
    { constraints, schema: { hide: true } },
    async (request, reply) => {
      const params = interactionParamsSchema.safeParse(request.params);
      const query = finishQuerySchema.safeParse(request.query);
      if (!params.success || !query.success) {
        return errorReply(reply, 'This sign-in link is not valid.');
      }
      let outcome: TicketOutcome;
      try {
        outcome = readTicket(options.ticketKey, {
          ticket: query.data.ticket,
          uid: params.data.uid,
          now: options.now(),
        });
      } catch (error) {
        if (error instanceof TicketRefusedError)
          return errorReply(reply, error.message);
        throw error;
      }
      const pending = await server.interactionOf(request.raw, reply.raw);
      if (pending?.uid !== params.data.uid) {
        return errorReply(
          reply,
          'This sign-in was started in another browser or has ended.',
        );
      }
      const returnTo = await server.finish(
        request.raw,
        reply.raw,
        outcome.kind === 'approved'
          ? {
              kind: 'approved',
              account: {
                externalAuthUserId: outcome.externalAuthUserId,
                externalAuthOrgId: outcome.externalAuthOrgId,
              },
              grantId: outcome.grantId,
            }
          : { kind: 'denied' },
      );
      return reply.header('cache-control', 'no-store').redirect(returnTo, 303);
    },
  );
  return Promise.resolve();
};

export interface ConnectRoutesOptions {
  readonly service: ConnectService;
  readonly accountObserver?: AccountObserver;
}

/**
 * The approval page's routes. People only: an agent, or a support session,
 * never approves a connection.
 */
export const connectRoutes: FastifyPluginAsync<ConnectRoutesOptions> = (
  app,
  { service, accountObserver },
) => {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  const people = [app.requireActiveIdentity, app.requireHumanSession];

  typed.get(
    '/v1/connect/requests/:uid',
    {
      preHandler: people,
      schema: {
        operationId: 'getConnectRequest',
        summary: 'What an app asking to connect wants',
        params: connectRequestParamsSchema,
        response: { 200: connectRequestSchema },
      },
    },
    (request) =>
      service.describe(identityContextOf(request), request.params.uid),
  );

  typed.post(
    '/v1/connect/requests/:uid/approve',
    {
      preHandler: people,
      schema: {
        operationId: 'approveConnectRequest',
        summary: 'Connect an app in one of your organizations',
        params: connectRequestParamsSchema,
        body: connectApproveRequestSchema,
        response: { 200: connectFinishSchema },
      },
    },
    (request) =>
      service.approve(
        identityContextOf(request),
        request.params.uid,
        request.body,
        accountObserver && {
          // A device sign-in is the CLI's; a browser return is an MCP host's.
          onApproved: (grant) => {
            const cli = grant.deviceSignIn;
            accountObserver.observe(request, () => ({
              surface: cli ? 'cli' : 'mcp',
              checkpoint: 'credential_created',
              authMethod: cli ? 'cli_device_code' : 'mcp_oauth',
              principalId: grant.userId,
              account: { kind: 'user', id: grant.userId },
              credentialKind: cli ? 'cli_token' : 'mcp_oauth',
              idempotencyKey: `credential_created:${grant.grantId}`,
            }));
          },
        },
      ),
  );

  typed.post(
    '/v1/connect/requests/:uid/deny',
    {
      preHandler: people,
      schema: {
        operationId: 'denyConnectRequest',
        summary: 'Decline an app asking to connect',
        params: connectRequestParamsSchema,
        response: { 200: connectFinishSchema },
      },
    },
    (request) => service.deny(identityContextOf(request), request.params.uid),
  );
  return Promise.resolve();
};
