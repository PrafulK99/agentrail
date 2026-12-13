import { z } from 'zod';

import {
  canonicalDateTimeSchema,
  canonicalUuidSchema,
  paginatedResponseSchema,
  paginationQuerySchema,
} from './auth-tenancy/common.js';

/**
 * Agent tools analytics:
 * how agents use a workspace's MCP servers, its pages' WebMCP tools and its
 * API through command-line tools, from what its journey sources recorded.
 * Every member reads it.
 */

/** Which tab a call is counted on. */
export const AGENT_TOOL_SURFACES = ['mcp', 'webmcp', 'cli', 'api'] as const;
export type AgentToolSurface = (typeof AGENT_TOOL_SURFACES)[number];

/**
 * Who made a call, from the client's own name and its user agent: an agent,
 * a command-line tool, a scanner probing servers, or Agentrail's own checks.
 * Scanners and Agentrail's checks are left out unless asked for.
 */
export const AGENT_TOOL_CLIENT_CLASSES = [
  'agent',
  'cli',
  'scanner',
  'internal',
] as const;
export type AgentToolClientClass = (typeof AGENT_TOOL_CLIENT_CLASSES)[number];

/**
 * How a call ended. `tool_error` is a tool that answered and said it failed;
 * `error` is a JSON-RPC error, an HTTP status of 400 or more, or a thrown
 * WebMCP tool. `auth_challenge` is a 401 to a request that sent no
 * credential, the first step of signing in, and `unsupported_transport` a
 * GET, HEAD or DELETE an MCP server answered 405: neither is an error.
 */
export const AGENT_TOOL_OUTCOMES = [
  'ok',
  'tool_error',
  'error',
  'auth_challenge',
  'unsupported_transport',
] as const;
export type AgentToolOutcome = (typeof AGENT_TOOL_OUTCOMES)[number];

/** The periods the view reads, each ending now. */
export const AGENT_TOOL_PERIODS = ['24h', '7d', '30d', '28d', '90d'] as const;
export type AgentToolPeriod = (typeof AGENT_TOOL_PERIODS)[number];

export const agentToolsParamsSchema = z
  .object({ workspaceId: canonicalUuidSchema })
  .strict()
  .meta({ id: 'AgentToolsParams' });

const filterText = z.string().min(1).max(512);

export const agentToolsQuerySchema = z
  .object({
    surface: z.enum(AGENT_TOOL_SURFACES),
    period: z.enum(AGENT_TOOL_PERIODS).default('7d'),
    service: filterText.optional(),
    client: filterText.optional(),
    tool: filterText.optional(),
    /** Count scanners and Agentrail's own checks too. */
    includeScanners: z.stringbool().default(false),
  })
  .strict()
  .meta({ id: 'AgentToolsQuery' });
export type AgentToolsQuery = z.infer<typeof agentToolsQuerySchema>;

/** A table of tools or clients, busiest first, a page at a time. */
export const agentToolPageQuerySchema = agentToolsQuerySchema
  .extend(paginationQuerySchema.shape)
  .strict()
  .meta({ id: 'AgentToolPageQuery' });
export type AgentToolPageQuery = z.infer<typeof agentToolPageQuerySchema>;

export const agentToolCallsQuerySchema = agentToolsQuerySchema
  .extend(paginationQuerySchema.shape)
  .extend({ outcome: z.enum(AGENT_TOOL_OUTCOMES).optional() })
  .strict()
  .meta({ id: 'AgentToolCallsQuery' });
export type AgentToolCallsQuery = z.infer<typeof agentToolCallsQuerySchema>;

const rate = z.number().min(0).max(1).nullable();
const milliseconds = z.number().nonnegative().nullable();
const bytes = z.number().nonnegative().nullable();

const windowSchema = z
  .object({ from: canonicalDateTimeSchema, to: canonicalDateTimeSchema })
  .strict();

/**
 * One period's numbers. Rates and percentiles are over calls (`calls`), and
 * null when there were none. Estimated tokens are a result's size divided by
 * four, an estimate whatever model read it.
 */
export const agentToolTotalsSchema = z
  .object({
    calls: z.number().int().nonnegative(),
    errorRate: rate,
    toolErrorRate: rate,
    p50Ms: milliseconds,
    p95Ms: milliseconds,
    p99Ms: milliseconds,
    activeClients: z.number().int().nonnegative(),
    estimatedOutputTokens: z.number().int().nonnegative().nullable(),
  })
  .strict()
  .meta({ id: 'AgentToolTotals' });

const journeyBand = z.enum(['losing_here', 'half_drop', 'steady']).nullable();

export const agentToolSummarySchema = z
  .object({
    window: windowSchema,
    current: agentToolTotalsSchema,
    journeys: z.strictObject({
      total: z.number().int().nonnegative(),
      listedTools: z.number().int().nonnegative(),
      calledTool: z.number().int().nonnegative(),
      discoverBand: journeyBand,
      callBand: journeyBand,
    }),
    surfaceCounts: z.strictObject({
      mcp: z.number().int().nonnegative(),
      webmcp: z.number().int().nonnegative(),
      cli: z.number().int().nonnegative(),
      api: z.number().int().nonnegative(),
    }),
    /** The same length of time just before. */
    previous: agentToolTotalsSchema,
    /** GET, HEAD and DELETE requests an MCP server answered 405, in the period. */
    unsupportedTransport: z.number().int().nonnegative(),
    /** 401s to requests that sent no credential, in the period. */
    authChallenges: z.number().int().nonnegative(),
  })
  .strict()
  .meta({ id: 'AgentToolSummary' });
export type AgentToolSummary = z.infer<typeof agentToolSummarySchema>;

export const AGENT_TOOL_BUCKETS = ['1h', '6h', '1d'] as const;

export const agentToolUsageSchema = z
  .object({
    window: windowSchema,
    bucket: z.enum(AGENT_TOOL_BUCKETS),
    points: z.array(
      z
        .object({
          start: canonicalDateTimeSchema,
          /** An MCP method, `execute` for WebMCP, an HTTP method for a CLI. */
          method: z.string().min(1),
          calls: z.number().int().nonnegative(),
          errors: z.number().int().nonnegative(),
        })
        .strict(),
    ),
  })
  .strict()
  .meta({ id: 'AgentToolUsage' });
export type AgentToolUsage = z.infer<typeof agentToolUsageSchema>;

export const agentToolHealthSchema = z
  .object({
    /** The tool, resource or prompt; for a CLI, the route it called. */
    name: z.string().nullable(),
    /** The MCP method, `execute` for WebMCP, the HTTP method for a CLI. */
    method: z.string().min(1),
    calls: z.number().int().nonnegative(),
    errorRate: rate,
    toolErrorRate: rate,
    p50Ms: milliseconds,
    p95Ms: milliseconds,
    p99Ms: milliseconds,
    alwaysFails: z.boolean(),
    averageResultBytes: bytes,
    p95ResultBytes: bytes,
    averageEstimatedTokens: z.number().nonnegative().nullable(),
  })
  .strict()
  .meta({ id: 'AgentToolHealth' });

export const agentToolHealthListSchema = z
  .object({
    window: windowSchema,
    items: z.array(agentToolHealthSchema),
    /** The next page of quieter tools; null when this page is the last. */
    nextCursor: z.string().nullable(),
  })
  .strict()
  .meta({ id: 'AgentToolHealthList' });
export type AgentToolHealthList = z.infer<typeof agentToolHealthListSchema>;

/**
 * One client in a period: its calls under one name, harness and class. Its
 * version and protocol are the latest its calls carried, null when none did.
 */
export const agentToolClientSchema = z
  .object({
    clientName: z.string().nullable(),
    clientVersion: z.string().nullable(),
    protocol: z.string().nullable(),
    /** The agent the client is, where its name or user agent says. */
    harness: z.string().nullable(),
    clientClass: z.enum(AGENT_TOOL_CLIENT_CLASSES),
    calls: z.number().int().nonnegative(),
    errorRate: rate,
    p95Ms: milliseconds,
    unsupportedTransport: z.number().int().nonnegative(),
    /**
     * The linked journeys of the client's calls in the period (the same
     * calls `calls` counts, so no unsupported transport): all of them, those
     * that listed tools, and those that called one.
     */
    journeys: z
      .object({
        total: z.number().int().nonnegative(),
        listedTools: z.number().int().nonnegative(),
        calledTool: z.number().int().nonnegative(),
      })
      .strict(),
  })
  .strict()
  .meta({ id: 'AgentToolClient' });

export const agentToolClientListSchema = z
  .object({
    window: windowSchema,
    items: z.array(agentToolClientSchema),
    /** The next page of quieter clients; null when this page is the last. */
    nextCursor: z.string().nullable(),
  })
  .strict()
  .meta({ id: 'AgentToolClientList' });
export type AgentToolClientList = z.infer<typeof agentToolClientListSchema>;

export const agentToolCallSchema = z
  .object({
    eventId: z.string().min(1),
    occurredAt: canonicalDateTimeSchema,
    surface: z.enum(AGENT_TOOL_SURFACES),
    method: z.string().min(1),
    name: z.string().nullable(),
    service: z.string().nullable(),
    clientName: z.string().nullable(),
    clientVersion: z.string().nullable(),
    harness: z.string().nullable(),
    clientClass: z.enum(AGENT_TOOL_CLIENT_CLASSES),
    outcome: z.enum(AGENT_TOOL_OUTCOMES),
    httpStatus: z.number().int().nullable(),
    jsonrpcErrorCode: z.number().int().nullable(),
    errorType: z.string().nullable(),
    durationMs: z.number().nonnegative(),
    requestBytes: bytes,
    responseBytes: bytes,
    /** The linked journey the call's step is in; null until it is linked. */
    journeyId: z.string().nullable(),
    hasPayload: z.boolean(),
    /** False for what a page sent with a public key: anyone could have sent it. */
    verified: z.boolean(),
  })
  .strict()
  .meta({ id: 'AgentToolCall' });
export type AgentToolCall = z.infer<typeof agentToolCallSchema>;

export const agentToolCallListSchema = paginatedResponseSchema(
  agentToolCallSchema,
  'AgentToolCallList',
);
export type AgentToolCallList = z.infer<typeof agentToolCallListSchema>;

export const agentToolCallParamsSchema = agentToolsParamsSchema
  .extend({ eventId: z.string().min(1).max(256) })
  .strict()
  .meta({ id: 'AgentToolCallParams' });

/**
 * A call's captured content, as the SDK's redact hook let it through: JSON
 * text, null where none was captured. A part is `truncated` when the SDK had
 * to cut it to send it. After a year it is `expired`, and both parts are null.
 */
export const agentToolPayloadSchema = z
  .object({
    eventId: z.string().min(1),
    state: z.enum(['available', 'expired']),
    request: z.string().nullable(),
    response: z.string().nullable(),
    requestTruncated: z.boolean(),
    responseTruncated: z.boolean(),
    verified: z.boolean(),
    expiresAt: canonicalDateTimeSchema,
  })
  .strict()
  .meta({ id: 'AgentToolPayload' });
export type AgentToolPayload = z.infer<typeof agentToolPayloadSchema>;

/** An Admin's switch on one source: whether the collector keeps its payloads. */
export const journeySourcePayloadCaptureRequestSchema = z
  .object({ payloadCapture: z.boolean() })
  .strict()
  .meta({ id: 'JourneySourcePayloadCaptureRequest' });
