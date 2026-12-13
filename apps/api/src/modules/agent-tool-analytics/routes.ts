import {
  agentToolCallListSchema,
  agentToolCallParamsSchema,
  agentToolCallsQuerySchema,
  agentToolClientListSchema,
  agentToolHealthListSchema,
  agentToolPageQuerySchema,
  agentToolPayloadSchema,
  agentToolsParamsSchema,
  agentToolsQuerySchema,
  agentToolSummarySchema,
  agentToolUsageSchema,
} from '@agentrail/contracts';
import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync } from 'fastify';

import { organizationContextOf } from '../../plugins/authentication.js';
import type { AgentToolAnalyticsService } from './service.js';

export interface AgentToolAnalyticsRoutesOptions {
  readonly analytics: AgentToolAnalyticsService;
}

/** How agents use a workspace's MCP servers, WebMCP tools and API: any member reads it. */
export const agentToolAnalyticsRoutes: FastifyPluginAsync<
  AgentToolAnalyticsRoutesOptions
> = (app, { analytics }) => {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  const base = '/v1/workspaces/:workspaceId/agent-tools';
  const member = app.requireOrganizationMember;

  typed.get(
    `${base}/summary`,
    {
      preHandler: member,
      schema: {
        operationId: 'getAgentToolSummary',
        summary:
          "A period's calls, error rates, latency, clients and estimated tokens, against the period before",
        params: agentToolsParamsSchema,
        querystring: agentToolsQuerySchema,
        response: { 200: agentToolSummarySchema },
      },
    },
    (request) =>
      analytics.summary(
        organizationContextOf(request),
        request.params.workspaceId,
        request.query,
      ),
  );

  typed.get(
    `${base}/usage`,
    {
      preHandler: member,
      schema: {
        operationId: 'getAgentToolUsage',
        summary: "A period's calls and errors by method, over time",
        params: agentToolsParamsSchema,
        querystring: agentToolsQuerySchema,
        response: { 200: agentToolUsageSchema },
      },
    },
    (request) =>
      analytics.usage(
        organizationContextOf(request),
        request.params.workspaceId,
        request.query,
      ),
  );

  typed.get(
    `${base}/tools`,
    {
      preHandler: member,
      schema: {
        operationId: 'listAgentToolHealth',
        summary:
          "Each tool's (or CLI route's) calls, error rates, latency and result size in a period, busiest first",
        params: agentToolsParamsSchema,
        querystring: agentToolPageQuerySchema,
        response: { 200: agentToolHealthListSchema },
      },
    },
    (request) =>
      analytics.tools(
        organizationContextOf(request),
        request.params.workspaceId,
        request.query,
      ),
  );

  typed.get(
    `${base}/clients`,
    {
      preHandler: member,
      schema: {
        operationId: 'listAgentToolClients',
        summary:
          "Each client's calls, errors and latency in a period, with its journeys that listed and called tools",
        params: agentToolsParamsSchema,
        querystring: agentToolPageQuerySchema,
        response: { 200: agentToolClientListSchema },
      },
    },
    (request) =>
      analytics.clients(
        organizationContextOf(request),
        request.params.workspaceId,
        request.query,
      ),
  );

  typed.get(
    `${base}/calls`,
    {
      preHandler: member,
      schema: {
        operationId: 'listAgentToolCalls',
        summary:
          "A period's calls, newest first, each with its journey and whether its payload was captured",
        params: agentToolsParamsSchema,
        querystring: agentToolCallsQuerySchema,
        response: { 200: agentToolCallListSchema },
      },
    },
    (request) =>
      analytics.calls(
        organizationContextOf(request),
        request.params.workspaceId,
        request.query,
      ),
  );

  typed.get(
    `${base}/calls/:eventId/payload`,
    {
      preHandler: member,
      schema: {
        operationId: 'getAgentToolPayload',
        summary:
          "A call's captured request and result, as its SDK's redact hook let them through",
        params: agentToolCallParamsSchema,
        response: { 200: agentToolPayloadSchema },
      },
    },
    (request) =>
      analytics.payload(
        organizationContextOf(request),
        request.params.workspaceId,
        request.params.eventId,
        request.signal,
      ),
  );

  return Promise.resolve();
};
