import type { WrapJourneyTool } from '../../ports/backend-journey-recorder.js';
import {
  registerAppResource,
  registerAppTool,
} from '@modelcontextprotocol/ext-apps/server';
import { McpServer, type CallToolResult } from '@modelcontextprotocol/server';

import type { OrganizationAccessContext } from '../../access/access-context-service.js';
import { InvariantViolationError } from '../../errors/index.js';
import { areaOf, type AgentTool } from './definition.js';
import { outcomeText, runTool } from './tool-call.js';
import type { ToolHandler, ToolOutcome } from './tool-kit.js';
import {
  RESOURCE_MIME_TYPE,
  viewUri,
  WEB_APP_URL_META,
  type ViewName,
  type ViewPages,
} from './views.js';

/**
 * A tool, or the MCP SDK itself, failed while serving a request: our failure,
 * never the caller's.
 */
export class AgentToolFailureError extends Error {
  override readonly name = 'AgentToolFailureError';
}

/**
 * Per request: an error no tool expected, kept for the route to raise after
 * the MCP exchange, so it reaches the API's error handler (log, Sentry, 500)
 * instead of being returned to the client with its internal message.
 */
export interface McpCallState {
  unexpected?: unknown;
  /** The tool that failed unexpectedly, when one did. */
  failedTool?: string;
  /**
   * The first error the MCP SDK caught itself while serving the request: the
   * server failing to build or connect, never a tool. The SDK reports client
   * rejections here too, so this is only the cause of a 5xx it answered.
   */
  sdkError?: Error;
}

const INSTRUCTIONS = [
  'Agentrail tools act in the one organization this connection was authorized for, with the permissions of the person who authorized it.',
  'A tool that takes workspaceId uses the default workspace when it is omitted; workspaces_list shows every workspace and the default.',
];

/** The tool agents report problems with Agentrail itself with. */
const REPORT_TOOL = 'feedback_report_problem';

/** Invites agents to report problems with Agentrail itself. */
const AGENTRAIL_FEEDBACK_INVITATION =
  'If something in Agentrail blocks or confuses you, you may tell the Agentrail team with feedback_report_problem: the report goes to Agentrail, not to this organization. It is optional, once per task; describe the task in general terms, without credentials or private conversations.';

/**
 * What the server tells a client at initialization; where the client is
 * offered `feedback_report_problem`, the invitation to use it too.
 */
export function mcpInstructions(agentrailFeedback: boolean): string {
  return [
    ...INSTRUCTIONS,
    ...(agentrailFeedback ? [AGENTRAIL_FEEDBACK_INVITATION] : []),
  ].join(' ');
}

/** What an unexpected failure's answer adds to its message. */
const AGENTRAIL_FAILURE_INVITATION =
  'If this blocked you, you may tell the Agentrail team with feedback_report_problem. It is optional, once per task, without credentials or private conversations.';

/**
 * The invitation an unexpected failure carries: where the caller is offered
 * the report tool, and the failure is not the report tool's own.
 */
export function failureInvitation(input: {
  agentrailFeedback: boolean;
  readOnly: boolean;
  state: McpCallState;
}): string | null {
  return input.agentrailFeedback &&
    !input.readOnly &&
    input.state.failedTool !== REPORT_TOOL
    ? AGENTRAIL_FAILURE_INVITATION
    : null;
}

function toResult(
  outcome: ToolOutcome,
  meta?: Record<string, unknown>,
): CallToolResult {
  if (outcome.kind === 'error') {
    return {
      isError: true,
      content: [{ type: 'text', text: outcomeText(outcome) }],
    };
  }
  return {
    content: [{ type: 'text', text: outcomeText(outcome) }],
    structuredContent: outcome.data,
    ...(meta ? { _meta: meta } : {}),
  };
}

const VIEW_TITLES: Readonly<Record<ViewName, string>> = {
  'simulation-run': 'Simulation run',
};

/**
 * A view's page, for a host to show in a sandboxed frame. It may reach no
 * origin at all: every script and style is inside the page.
 */
function registerView(server: McpServer, name: ViewName, page: string): void {
  const uri = viewUri(name);
  const ui = { csp: { connectDomains: [], resourceDomains: [] } };
  registerAppResource(
    server,
    VIEW_TITLES[name],
    uri,
    { _meta: { ui } },
    () => ({
      contents: [
        { uri, mimeType: RESOURCE_MIME_TYPE, text: page, _meta: { ui } },
      ],
    }),
  );
}

/**
 * Whether a caller is offered a tool: its role must be one the tool allows, and the read-only endpoint offers only tools that read,
 * which the catalog test ties to the operations each tool covers.
 */
export function offers(
  tool: AgentTool,
  caller: { role: OrganizationAccessContext['role']; readOnly: boolean },
): boolean {
  const roleAllows = tool.role === 'member' || caller.role === 'admin';
  return roleAllows && (!caller.readOnly || tool.annotations.readOnlyHint);
}

/**
 * Whether the caller's organization has the tool's area at all: the `sdk`
 * tools only where SDK setup is available to it,
 * so an organization outside the allowlist sees what the switch off shows.
 */
export function areaAvailable(
  tool: AgentTool,
  organization: { readonly sdkSetup: boolean },
): boolean {
  return areaOf(tool) !== 'sdk' || organization.sdkSetup;
}

/**
 * One server for one request, serving its caller the catalog's tools that it
 * is offered. A tool it is not offered is not registered, so a call to it is
 * answered like a call to a tool that does not exist.
 */
export function createAgentMcpServer(input: {
  wrapJourneyTool?: WrapJourneyTool;
  context: OrganizationAccessContext;
  readOnly: boolean;
  /** The catalog this application serves: Core's tools and its extensions'. */
  tools: readonly AgentTool[];
  handlers: Readonly<Record<string, ToolHandler>>;
  state: McpCallState;
  views: ViewPages;
  /** The web app's origin, which a view's "Open in Agentrail" goes to. */
  webAppUrl: string;
  /** Whether Agentrail's own feedback project is set. */
  agentrailFeedback: boolean;
  /** Whether SDK setup is available to the caller's organization. */
  sdkSetup: boolean;
}): McpServer {
  const server = new McpServer(
    { name: 'agentrail', title: 'Agentrail', version: '0.0.0' },
    {
      // The read-only server never offers the report tool, so it never
      // invites an agent to use it.
      instructions: mcpInstructions(input.agentrailFeedback && !input.readOnly),
      // A stateless server never tells a client its tools or resources
      // changed. Saying so is also what makes the SDK close a client's
      // request to listen for those notifications at once, instead of
      // holding it open until the route's deadline.
      capabilities: {
        tools: { listChanged: false },
        resources: { listChanged: false },
      },
    },
  );
  const caller = { role: input.context.role, readOnly: input.readOnly };
  const offered = input.tools.filter(
    (one) =>
      offers(one, caller) && areaAvailable(one, { sdkSetup: input.sdkSetup }),
  );
  for (const name of new Set(offered.flatMap((tool) => tool.view ?? []))) {
    registerView(server, name, input.views[name]);
  }
  for (const tool of offered) {
    const handler = input.handlers[tool.name];
    if (!handler)
      throw new InvariantViolationError(
        `Agent tool ${tool.name} has no handler`,
      );
    const config = {
      title: tool.title,
      description: tool.description,
      inputSchema: tool.input,
      annotations: tool.annotations,
    };
    const meta = tool.view
      ? { [WEB_APP_URL_META]: input.webAppUrl }
      : undefined;
    const call = async (
      args: Record<string, unknown>,
    ): Promise<CallToolResult> => {
      try {
        return toResult(await runTool(handler, input.context, args), meta);
      } catch (error) {
        // A failure is reported once, by the API's error handler like any
        // other, after the MCP exchange.
        input.state.unexpected = error;
        input.state.failedTool = tool.name;
        return toResult({
          kind: 'error',
          message: 'Something went wrong on our side. Try again in a moment.',
        });
      }
    };
    const captured =
      input.wrapJourneyTool === undefined
        ? call
        : input.wrapJourneyTool(tool.name, call);
    if (tool.view) {
      registerAppTool(
        server,
        tool.name,
        { ...config, _meta: { ui: { resourceUri: viewUri(tool.view) } } },
        captured,
      );
    } else {
      server.registerTool(tool.name, config, captured);
    }
  }
  return server;
}

/** Fails startup when the catalog and the handlers disagree. */
export function assertHandlersMatchCatalog(
  handlers: Readonly<Record<string, ToolHandler>>,
  catalog: readonly AgentTool[],
): void {
  const tools = new Set(catalog.map((tool) => tool.name));
  const handled = new Set(Object.keys(handlers));
  const missing = [...tools].filter((name) => !handled.has(name));
  const extra = [...handled].filter((name) => !tools.has(name));
  if (missing.length > 0 || extra.length > 0) {
    throw new InvariantViolationError(
      `Agent tool handlers disagree with the catalog: missing ${missing.join(', ') || 'none'}; unknown ${extra.join(', ') || 'none'}`,
    );
  }
}
