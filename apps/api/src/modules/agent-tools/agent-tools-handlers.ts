import {
  agentToolCallsQuerySchema,
  agentToolPageQuerySchema,
  agentToolsQuerySchema,
} from '@agentrail/contracts';

import { NotFoundError } from '../../errors/index.js';
import {
  UNTRUSTED_NOTICE,
  countOf,
  error,
  field,
  nextPage,
  required,
  result,
  workspaceResolver,
  type AgentToolServices,
  type ToolHandler,
} from './tool-kit.js';

const DEFAULT_LIMIT = 50;

/** The query a view reads: the tool's JSON input in the route's own shape. */
function queryOf(input: Record<string, unknown>) {
  const includeScanners = field<boolean>(input, 'includeScanners');
  return {
    surface: field<string>(input, 'surface'),
    period: field<string>(input, 'period'),
    service: field<string>(input, 'service'),
    client: field<string>(input, 'client'),
    tool: field<string>(input, 'tool'),
    includeScanners:
      includeScanners === undefined ? undefined : String(includeScanners),
  };
}

/** A table's query: the filters and the page. */
function pageQueryOf(input: Record<string, unknown>) {
  return agentToolPageQuerySchema.parse(
    defined({
      ...queryOf(input),
      cursor: field<string>(input, 'cursor'),
      limit: field<number>(input, 'limit') ?? DEFAULT_LIMIT,
    }),
  );
}

/** Drops absent values so the route's schema applies its own defaults. */
function defined(values: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== undefined),
  );
}

export function createAgentToolAnalyticsToolHandlers(
  services: AgentToolServices,
): Readonly<Record<string, ToolHandler>> {
  const workspaceOf = workspaceResolver(services.context);
  const analytics = services.agentToolAnalytics;
  return {
    async analytics_get_agent_tools(context, input) {
      const workspaceId = await workspaceOf(context, input);
      const view = required(input, 'view');
      if (view === 'calls') {
        const page = await analytics.calls(
          context,
          workspaceId,
          agentToolCallsQuerySchema.parse(
            defined({
              ...queryOf(input),
              outcome: field<string>(input, 'outcome'),
              cursor: field<string>(input, 'cursor'),
              limit: field<number>(input, 'limit') ?? DEFAULT_LIMIT,
            }),
          ),
        );
        return result(`${countOf(page.items, 'call')}.${nextPage(page)}`, page);
      }
      const query = agentToolsQuerySchema.parse(defined(queryOf(input)));
      switch (view) {
        case 'summary': {
          const summary = await analytics.summary(context, workspaceId, query);
          return result(
            `${String(summary.current.calls)} calls in the period, ${String(summary.previous.calls)} the period before.`,
            summary,
          );
        }
        case 'usage': {
          const usage = await analytics.usage(context, workspaceId, query);
          return result(
            `${countOf(usage.points, 'point')}, one per method per ${usage.bucket}.`,
            usage,
          );
        }
        case 'tools': {
          const tools = await analytics.tools(
            context,
            workspaceId,
            pageQueryOf(input),
          );
          return result(
            `${countOf(tools.items, 'tool')}, busiest first.${nextPage(tools)}`,
            tools,
          );
        }
        default: {
          const clients = await analytics.clients(
            context,
            workspaceId,
            pageQueryOf(input),
          );
          return result(
            `${countOf(clients.items, 'client')}, busiest first.${nextPage(clients)}`,
            clients,
          );
        }
      }
    },

    async analytics_get_agent_tool_payload(context, input) {
      try {
        const payload = await analytics.payload(
          context,
          await workspaceOf(context, input),
          required(input, 'eventId'),
        );
        return result(
          payload.state === 'expired'
            ? 'This payload was kept a year and has expired.'
            : `The captured request and result. ${UNTRUSTED_NOTICE}`,
          payload,
          true,
        );
      } catch (failure: unknown) {
        if (failure instanceof NotFoundError) return error(failure.message);
        throw failure;
      }
    },
  };
}
