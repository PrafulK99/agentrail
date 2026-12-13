'use client';
import { useEffect } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type { PluginEnvironment } from '@agentrail/contracts';
import { useWorkspaceScope } from '../workspace-scope';
import { useJourneySourcePages } from '../journeys/queries';
import { performanceKeys as keys } from './keys';
import * as requests from './requests';
const firstWindowPage: { cursor: string; from?: string; to?: string } = {
  cursor: '',
};
const firstWorkflowPage: typeof firstWindowPage & {
  trackingVersionId?: string;
} = { cursor: '' };
export function usePerformanceSources() {
  const sources = useJourneySourcePages(true);
  const choices =
    sources.data?.pages.flatMap((page) =>
      page.items
        .filter((source) => source.kind !== 'browser')
        .map((source) => ({
          value: source.id,
          label: source.label,
        })),
    ) ?? [];
  return { sources, choices };
}
export function useTracking(workflowId: string) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: keys.tracking(scope, workflowId),
    enabled,
    queryFn: ({ signal }) =>
      requests.getTracking(api, scope.workspaceId, workflowId, signal),
  });
}
export function useNamespaces() {
  const { api, scope, enabled } = useWorkspaceScope();
  return useInfiniteQuery({
    queryKey: keys.namespaces(scope),
    enabled,
    initialPageParam: '',
    queryFn: ({ pageParam, signal }) =>
      requests.listNamespaces(api, scope.workspaceId, pageParam, signal),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
}
export function usePlugins() {
  const { api, scope, enabled } = useWorkspaceScope();
  return useInfiniteQuery({
    queryKey: keys.plugins(scope),
    enabled,
    initialPageParam: '',
    queryFn: ({ pageParam, signal }) =>
      requests.listPlugins(api, scope.workspaceId, pageParam, signal),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
}
// One plugin's row in the list, for its page's Updated fact: the list is
// read page by page until the row is found or the list ends.
export function usePluginListing(id: string) {
  const list = usePlugins();
  const row = list.data?.pages
    .flatMap((page) => page.items)
    .find((item) => item.id === id);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = list;
  const looking = row === undefined && hasNextPage && !list.isError;
  useEffect(() => {
    if (looking && !isFetchingNextPage) void fetchNextPage();
  }, [looking, isFetchingNextPage, fetchNextPage]);
  return { row, pending: list.isPending || looking };
}
export function usePlugin(id: string) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: keys.plugin(scope, id),
    enabled,
    queryFn: ({ signal }) =>
      requests.getPlugin(api, scope.workspaceId, id, signal),
  });
}
export function useWorkflowPerformance(
  id: string,
  filter: { environment: PluginEnvironment; trackingVersionId?: string },
) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useInfiniteQuery({
    queryKey: keys.workflow(scope, id, filter),
    enabled,
    initialPageParam: firstWorkflowPage,
    queryFn: ({ pageParam, signal }) =>
      requests.workflowPerformance(
        api,
        scope.workspaceId,
        id,
        { ...filter, ...pageParam, limit: 25 },
        signal,
      ),
    getNextPageParam: (page) =>
      page.attempts.nextCursor && page.tracking
        ? {
            cursor: page.attempts.nextCursor,
            trackingVersionId: page.tracking.id,
            from: page.window.from,
            to: page.window.to,
          }
        : undefined,
  });
}
export function usePluginPerformance(
  id: string,
  environment: PluginEnvironment,
) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useInfiniteQuery({
    queryKey: keys.participation(scope, id, { environment }),
    enabled,
    initialPageParam: firstWindowPage,
    queryFn: ({ pageParam, signal }) =>
      requests.pluginPerformance(
        api,
        scope.workspaceId,
        id,
        { environment, ...pageParam, limit: 25 },
        signal,
      ),
    getNextPageParam: (page) =>
      page.attempts.nextCursor
        ? {
            cursor: page.attempts.nextCursor,
            from: page.window.from,
            to: page.window.to,
          }
        : undefined,
  });
}
export function useAttemptEvidence(id: string) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useInfiniteQuery({
    queryKey: keys.attempt(scope, id),
    enabled,
    initialPageParam: '',
    queryFn: ({ pageParam, signal }) =>
      requests.attemptEvidence(api, scope.workspaceId, id, pageParam, signal),
    getNextPageParam: (page) => page.evidence.nextCursor ?? undefined,
  });
}
