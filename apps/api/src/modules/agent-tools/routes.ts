import type { WrapJourneyTool } from '../../ports/backend-journey-recorder.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

import { createMcpHandler } from '@modelcontextprotocol/server';
import type {
  FastifyPluginAsync,
  FastifyRequest,
  preHandlerAsyncHookHandler,
} from 'fastify';

import {
  AuthenticationError,
  AuthorizationError,
  InvariantViolationError,
} from '../../errors/index.js';
import {
  bearerTokenOf,
  connectedAppOf,
  organizationContextOf,
} from '../../plugins/authentication.js';
import type { AgentAccessService } from '../agent-access/index.js';
import {
  MINIMUM_CLI_VERSION,
  isAgentrailCli,
  outdatedCliRefusal,
} from './cli-version.js';
import {
  AgentToolFailureError,
  createAgentMcpServer,
  failureInvitation,
  type McpCallState,
} from './mcp-server.js';
import type { AgentTool } from './definition.js';
import type { ToolHandler } from './tool-kit.js';
import type { ViewPages } from './views.js';
import { jsonRpcErrorCode, toolCallIsError } from './tool-result.js';

export interface McpRouteOptions {
  readonly wrapJourneyTool?: WrapJourneyTool;
  /** The catalog this application serves: Core's tools and its extensions'. */
  readonly tools: readonly AgentTool[];
  readonly handlers: Readonly<Record<string, ToolHandler>>;
  /** The MCP server's URL as registered with the authorization server: the token audience. */
  readonly resource: string;
  /** The read-only MCP server's URL, a resource of its own. */
  readonly readOnlyResource: string;
  /** The origin of the authorization server that issues tokens for it. */
  readonly authorizationServer: string;
  /**
   * The scope its tokens are issued with, named in the metadata and the 401
   * challenge: Agentrail's own sign-in server will not finish a sign-in that
   * asked for none. Absent for an external authorization server whose hosts
   * ask for none.
   */
  readonly scope?: string;
  /** Browser origins allowed to call it: the web app's CORS origins. */
  readonly allowedOrigins: readonly string[];
  /** Records each authorization's use and refuses a disconnected one. */
  readonly agentAccess: AgentAccessService;
  /** The built views, served to every connection whose tools use them. */
  readonly views: ViewPages;
  /** The web app's origin, which a view's "Open in Agentrail" goes to. */
  readonly webAppUrl: string;
  /** Whether Agentrail's own feedback project is set. */
  readonly agentrailFeedback: boolean;
  /** Whether SDK setup is available to an organization, which lists the `sdk` tools. */
  readonly sdkSetupAvailable: (orgId: string) => boolean;
}

/** The context the route resolved, handed through the SDK to the factory. */
interface McpRequestExtra {
  readonly wrapJourneyTool?: WrapJourneyTool;
  readonly tools: readonly AgentTool[];
  readonly handlers: Readonly<Record<string, ToolHandler>>;
  readonly views: ViewPages;
  readonly webAppUrl: string;
  readonly agentrailFeedback: boolean;
  readonly sdkSetup: boolean;
  readonly state: McpCallState;
  readonly context: ReturnType<typeof organizationContextOf>;
  readonly readOnly: boolean;
}

/** One MCP endpoint: its URL, which is its token audience, and what it serves. */
interface McpEndpoint {
  readonly resource: URL;
  readonly readOnly: boolean;
  readonly metadataPath: string;
  readonly metadataUrl: string;
}

/** JSON-RPC's range for errors a server defines; this one is "update the CLI". */
const OUTDATED_CLI = -32000;

/**
 * A tool request's JSON-RPC id, or undefined for anything else: connecting
 * and discovery still work for an outdated CLI, so it reaches the refusal.
 */
function toolRequestId(body: unknown): string | number | null | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const { method, id } = body as { method?: unknown; id?: unknown };
  if (typeof method !== 'string' || !method.startsWith('tools/')) {
    return undefined;
  }
  return typeof id === 'string' || typeof id === 'number' ? id : null;
}

/** The header a Streamable HTTP server names its session in. */
const SESSION_HEADER = 'mcp-session-id';

function isInitialize(body: unknown): boolean {
  return (
    typeof body === 'object' &&
    body !== null &&
    (body as { method?: unknown }).method === 'initialize'
  );
}

function endpointOf(resource: string, readOnly: boolean): McpEndpoint {
  const url = new URL(resource);
  const metadataPath = `/.well-known/oauth-protected-resource${url.pathname}`;
  return {
    resource: url,
    readOnly,
    metadataPath,
    metadataUrl: new URL(metadataPath, url).href,
  };
}

export function webRequest(request: FastifyRequest, resource: string): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    // The session id is the route's, for the journey recorder: the stateless
    // SDK never sees a session it did not create.
    if (
      value === undefined ||
      name === 'content-length' ||
      name === SESSION_HEADER
    )
      continue;
    for (const one of Array.isArray(value) ? value : [value]) {
      headers.append(name, one);
    }
  }
  return new Request(new URL(request.url, resource), {
    method: 'POST',
    headers,
    body: JSON.stringify(request.body),
  });
}

/**
 * The MCP server: Streamable HTTP, stateless, answering 2026-07-28 clients
 * with JSON and 2025-era clients through the SDK's stateless fallback. Two
 * endpoints, each its own OAuth resource: the full server and the read-only
 * one. Only a connected app for a member of its authorized
 * organization gets in, with a token for that endpoint; a 401 points the
 * client at the endpoint's metadata.
 */
export const mcpRoutes: FastifyPluginAsync<McpRouteOptions> = (
  app,
  options,
) => {
  const endpoints = [
    endpointOf(options.resource, false),
    endpointOf(options.readOnlyResource, true),
  ];

  // The call state of the request being served, for the SDK's error hook,
  // which every request shares.
  const serving = new AsyncLocalStorage<McpCallState>();
  const mcp = createMcpHandler(
    (ctx) => {
      const extra = ctx.authInfo?.extra as McpRequestExtra | undefined;
      if (!extra)
        throw new InvariantViolationError(
          'MCP request reached the server unauthenticated',
        );
      return createAgentMcpServer(extra);
    },
    {
      legacy: 'stateless',
      responseMode: 'json',
      onerror: (error) => {
        const state = serving.getStore();
        if (state) state.sdkError ??= error;
      },
    },
  );

  app.addHook('onSend', (request, reply, _payload, next) => {
    const path = request.url.split('?')[0];
    const endpoint = endpoints.find((one) => one.resource.pathname === path);
    if (endpoint && reply.statusCode === 401) {
      void reply.header(
        'www-authenticate',
        options.scope === undefined
          ? `Bearer resource_metadata="${endpoint.metadataUrl}"`
          : `Bearer resource_metadata="${endpoint.metadataUrl}", scope="${options.scope}"`,
      );
    }
    next();
  });

  // Other MCP hosts never send the CLI's user agent.
  const refuseOutdatedCli: preHandlerAsyncHookHandler = async (
    request,
    reply,
  ) => {
    const refusal = outdatedCliRefusal(request.headers['user-agent']);
    const toolId = toolRequestId(request.body);
    if (refusal === undefined || toolId === undefined) return;
    await reply.send({
      jsonrpc: '2.0',
      id: toolId,
      error: {
        code: OUTDATED_CLI,
        message: refusal,
        data: { minimumVersion: MINIMUM_CLI_VERSION },
      },
    });
  };

  for (const endpoint of endpoints) {
    serveEndpoint(endpoint);
  }

  function serveEndpoint(endpoint: McpEndpoint): void {
    app.get(endpoint.metadataPath, { schema: { hide: true } }, () => ({
      resource: endpoint.resource.href,
      authorization_servers: [new URL(options.authorizationServer).origin],
      ...(options.scope === undefined
        ? {}
        : { scopes_supported: [options.scope] }),
      bearer_methods_supported: ['header'],
      resource_name: endpoint.readOnly ? 'Agentrail (read-only)' : 'Agentrail',
    }));

    app.post(
      endpoint.resource.pathname,
      {
        // A CLI older than the minimum is told how to update before
        // its token is checked, so one holding a sign-in the server no
        // longer accepts hears the update command, not "sign in again".
        preHandler: [refuseOutdatedCli, app.requireConnectedApp],
        schema: { hide: true },
      },
      async (request, reply) => {
        // MCP transport rule: a browser origin must be one the API trusts.
        const origin = request.headers.origin;
        if (origin !== undefined && !options.allowedOrigins.includes(origin)) {
          throw new AuthorizationError(
            'Requests from this website are not allowed to reach the MCP server.',
          );
        }
        const connectedApp = connectedAppOf(request);
        // A token is for one endpoint: a read-only connection cannot be
        // used against the full server, nor the reverse.
        if (connectedApp.readOnly !== endpoint.readOnly) {
          throw new AuthenticationError(
            'This connected-app token is for the other MCP endpoint. Use the endpoint the app was connected to.',
          );
        }
        // /003: the authorization is recorded at its first use and
        // refused once disconnected.
        await options.agentAccess.recordUse(
          organizationContextOf(request),
          connectedApp,
          request.log,
        );
        const state: McpCallState = {};
        const response = await serving.run(state, () =>
          mcp.fetch(webRequest(request, endpoint.resource.href), {
            parsedBody: request.body,
            authInfo: {
              token: bearerTokenOf(request),
              clientId: connectedApp.caller.ref,
              scopes: [],
              extra: {
                ...(options.wrapJourneyTool === undefined
                  ? {}
                  : { wrapJourneyTool: options.wrapJourneyTool }),
                tools: options.tools,
                handlers: options.handlers,
                views: options.views,
                webAppUrl: options.webAppUrl,
                agentrailFeedback: options.agentrailFeedback,
                sdkSetup: options.sdkSetupAvailable(
                  organizationContextOf(request).orgId,
                ),
                state,
                context: organizationContextOf(request),
                readOnly: endpoint.readOnly,
              } satisfies McpRequestExtra,
            },
          }),
        );
        // A 2025-era reply is an SSE stream the SDK returns before the tool
        // runs; on a stateless server it closes after its one message, so the
        // whole body is read before deciding whether a tool failed.
        const body = await response.text();
        // Either failure below is answered with the error envelope, which
        // then invites the agent to report it where it can.
        request.failureNote = failureInvitation({
          agentrailFeedback: options.agentrailFeedback,
          readOnly: endpoint.readOnly,
          state,
        });
        if (state.unexpected instanceof Error) throw state.unexpected;
        if (state.unexpected !== undefined) {
          throw new AgentToolFailureError('An agent tool failed unexpectedly', {
            cause: state.unexpected,
          });
        }
        // A 5xx the SDK answered itself -- the server failing to build or
        // connect, not a tool -- is a failure like any other: raised, so the
        // error handler logs it with its cause and reports it once. The SDK's
        // 4xx answers are the client's and pass through.
        if (response.status >= 500) {
          throw new AgentToolFailureError(
            `The MCP server failed with HTTP ${String(response.status)}`,
            { cause: state.sdkError },
          );
        }
        // The journey step the recorder writes of this call says whether
        // the result it answered with said its tool failed; a call that
        // failed above is answered with no result, and says nothing.
        request.mcpIsError = toolCallIsError(request.body, body);
        request.mcpErrorCode = jsonRpcErrorCode(body);
        void reply.code(response.status);
        response.headers.forEach((value, name) => {
          void reply.header(name, value);
        });
        // A session id the client sends back on its later calls is what
        // proves one sitting's calls one journey to the journey recorder.
        // The server keeps none: the id is never checked and never
        // expires, and a client that omits it is served as before. The
        // CLI opens a connection per command, so one task would be as many
        // sittings: it gets none, and stays sessioned by its consent's day.
        if (
          isInitialize(request.body) &&
          response.status === 200 &&
          !isAgentrailCli(request.headers['user-agent'])
        )
          void reply.header(SESSION_HEADER, randomUUID());
        return reply.send(body);
      },
    );

    // Sessions and the 2025 notification stream do not exist on a stateless
    // server: GET and DELETE are refused.
    for (const method of ['GET', 'DELETE'] as const) {
      app.route({
        method,
        url: endpoint.resource.pathname,
        schema: { hide: true },
        handler: (_request, reply) =>
          reply.code(405).header('allow', 'POST').send(),
      });
    }
  }
  return Promise.resolve();
};
