'use client';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type { AgentToolsQuery } from '@agentrail/contracts';
import { useWorkspaceScope } from '../workspace-scope';
import { agentToolKeys as keys } from './keys';
import {
  readAgentTools,
  readAgentToolSummary,
  readAgentToolUsage,
} from './requests';

export function useAgentToolSummary(query: AgentToolsQuery) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: keys.read(scope, 'summary', query),
    enabled,
    queryFn: ({ signal }) =>
      readAgentToolSummary(api, scope.workspaceId, query, signal),
  });
}

/**
 * The summary already read for a query, never reading it: for a count shown
 * outside Real traffic, so opening another view sends no request.
 */
export function useLoadedAgentToolSummary(query: AgentToolsQuery) {
  const { api, scope } = useWorkspaceScope();
  return useQuery({
    queryKey: keys.read(scope, 'summary', query),
    enabled: false,
    queryFn: ({ signal }) =>
      readAgentToolSummary(api, scope.workspaceId, query, signal),
  });
}

export function useAgentToolUsage(query: AgentToolsQuery) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: keys.read(scope, 'usage', query),
    enabled,
    queryFn: ({ signal }) =>
      readAgentToolUsage(api, scope.workspaceId, query, signal),
  });
}

/** Tools (or a CLI's routes), busiest first, a page at a time. */
export function useAgentTools(query: AgentToolsQuery) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useInfiniteQuery({
    queryKey: keys.read(scope, 'tools', query),
    enabled,
    initialPageParam: '',
    queryFn: ({ signal, pageParam }) =>
      readAgentTools(
        api,
        scope.workspaceId,
        { ...query, ...(pageParam ? { cursor: pageParam } : {}) },
        signal,
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
}
