import {
  agentToolHealthListSchema,
  agentToolSummarySchema,
  agentToolUsageSchema,
  type AgentToolsQuery,
} from '@agentrail/contracts';
import type { Api } from '../client';

function base(workspaceId: string) {
  return `/v1/workspaces/${encodeURIComponent(workspaceId)}/agent-tools`;
}

function path(workspaceId: string, operation: string, query: object) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query))
    if (value !== undefined) params.set(key, String(value));
  return `${base(workspaceId)}/${operation}?${params.toString()}`;
}

export const readAgentToolSummary = (
  api: Api,
  workspaceId: string,
  query: AgentToolsQuery,
  signal: AbortSignal,
) =>
  api(path(workspaceId, 'summary', query), agentToolSummarySchema, { signal });

export const readAgentToolUsage = (
  api: Api,
  workspaceId: string,
  query: AgentToolsQuery,
  signal: AbortSignal,
) => api(path(workspaceId, 'usage', query), agentToolUsageSchema, { signal });

export const readAgentTools = (
  api: Api,
  workspaceId: string,
  query: AgentToolsQuery & { readonly cursor?: string },
  signal: AbortSignal,
) =>
  api(path(workspaceId, 'tools', query), agentToolHealthListSchema, { signal });
