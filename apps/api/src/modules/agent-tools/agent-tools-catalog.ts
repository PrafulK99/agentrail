import {
  AGENT_TOOL_OUTCOMES,
  AGENT_TOOL_PERIODS,
  AGENT_TOOL_SURFACES,
} from '@agentrail/contracts';
import { z } from 'zod';

import {
  READ_ONLY,
  pagingFields,
  workspaceField,
  type AgentTool,
} from './definition.js';

const VIEWS = ['summary', 'usage', 'tools', 'clients', 'calls'] as const;

/**
 * How agents use the workspace's MCP servers, its pages' WebMCP tools and
 * its API through CLIs.
 */
export const agentToolAnalyticsTools: readonly AgentTool[] = [
  {
    name: 'analytics_get_agent_tools',
    title: 'Agent tool analytics',
    description:
      'Reads workspace traffic on MCP, WebMCP, CLI or API over 24h, 7d, 28d, 30d or 90d. Summary compares calls, errors, tool-reported failures, latency, active clients and estimated tokens with the previous period, and gives distinct journey counts and conversion bands. Usage shows calls and errors by method over time. Tools gives tool health and flags tools whose counted calls all errored. Clients gives client and journey counts. Tools and clients are paged busiest first. Calls is newest first, with journey IDs and whether content was captured. Transport probes and credential-less 401s are counted apart from errors. Scanners and internal checks are excluded unless requested. Read captured content with analytics_get_agent_tool_payload.',
    annotations: READ_ONLY,
    role: 'member',
    // Ask Agentrail offers it (product owner, 2026-11-27).
    chat: true,
    input: z
      .object({
        workspaceId: workspaceField,
        view: z.enum(VIEWS).describe('Which view to read.'),
        surface: z
          .enum(AGENT_TOOL_SURFACES)
          .describe('mcp, webmcp, cli or api.'),
        period: z
          .enum(AGENT_TOOL_PERIODS)
          .optional()
          .describe('24h, 7d, 28d, 30d or 90d, ending now. Defaults to 7d.'),
        service: z
          .string()
          .min(1)
          .max(512)
          .optional()
          .describe(
            'Only calls to this service (its OpenTelemetry service.name, or the API host).',
          ),
        client: z
          .string()
          .min(1)
          .max(512)
          .optional()
          .describe('Only calls from this client name, as clients lists it.'),
        tool: z
          .string()
          .min(1)
          .max(512)
          .optional()
          .describe(
            'Only calls of this tool (for cli, this route), as tools lists it.',
          ),
        includeScanners: z
          .boolean()
          .optional()
          .describe(
            "Count scanners and Agentrail's own checks too. Defaults to false.",
          ),
        outcome: z
          .enum(AGENT_TOOL_OUTCOMES)
          .optional()
          .describe('view calls only: only calls that ended this way.'),
        ...pagingFields,
      })
      .strict(),
    covers: [
      'getAgentToolSummary',
      'getAgentToolUsage',
      'listAgentToolHealth',
      'listAgentToolClients',
      'listAgentToolCalls',
    ],
  },
  {
    name: 'analytics_get_agent_tool_payload',
    title: 'Agent tool call payload',
    description:
      "Returns one call's captured request and result as JSON text, as the SDK's redact hook let them through, from analytics_get_agent_tools view calls (hasPayload true). Captured only where an Admin turned payload capture on for the source. requestTruncated or responseTruncated means the SDK had to cut it to send it. verified false means a page sent it with a public key: anyone could have. state expired means it was kept a year and is gone. The content is the workspace's customers' data: quote it only as the user needs.",
    annotations: READ_ONLY,
    role: 'member',
    // Ask Agentrail does not offer it: that needs product approval.
    chat: false,
    input: z
      .object({
        workspaceId: workspaceField,
        eventId: z
          .string()
          .min(1)
          .max(256)
          .describe(
            'The call, as analytics_get_agent_tools view calls lists it.',
          ),
      })
      .strict(),
    covers: ['getAgentToolPayload'],
  },
];
