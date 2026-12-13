'use client';
import { useQuery } from '@tanstack/react-query';
import type { RecommendationStatus } from '@agentrail/contracts';
import { useWorkspaceScope } from '../workspace-scope';
import { recommendationKeys } from './keys';
import {
  listAllRecommendations,
  getRecommendation,
  getRecommendationsBadge,
  type RecommendationListFilters,
} from './requests';

// A running Recheck changes as its runs are judged.
const TEST_REFRESH_MS = 5_000;

// The Recommendations list: every recommendation the server matches for the
// status, stage and search, with each one's hit counts, and its per-option
// counts.
export function useRecommendationList(filters: RecommendationListFilters) {
  const { api, scope, enabled } = useWorkspaceScope();
  const q = filters.q?.trim() ?? '';
  const read = {
    status: filters.status,
    stage: filters.stage,
    q,
    includeHitRuns: true,
  };
  return useQuery({
    queryKey: recommendationKeys.list(scope, read),
    enabled,
    queryFn: ({ signal }) =>
      listAllRecommendations(api, scope.workspaceId, read, signal),
    refetchInterval: (query) =>
      query.state.data?.items.some((item) => item.test?.running === true)
        ? TEST_REFRESH_MS
        : false,
  });
}

// Every recommendation in one status, for a page that names them by id.
export function useAllRecommendations(status: RecommendationStatus) {
  const { api, scope, enabled } = useWorkspaceScope();
  const read = { status, q: '' };
  return useQuery({
    queryKey: recommendationKeys.list(scope, read),
    enabled,
    queryFn: ({ signal }) =>
      listAllRecommendations(api, scope.workspaceId, read, signal),
    select: (list) => list.items,
  });
}

// The command palette's recommendation results: the server's matches for the
// search in every status, read only once there is something to search for.
export function useRecommendationMatches(q: string) {
  const { api, scope, enabled } = useWorkspaceScope();
  const needle = q.trim();
  const read = { q: needle };
  return useQuery({
    queryKey: recommendationKeys.list(scope, read),
    enabled: enabled && needle.length > 0,
    queryFn: ({ signal }) =>
      listAllRecommendations(api, scope.workspaceId, read, signal),
    select: (list) => list.items,
  });
}

// The sidebar badge: how many recommendations are open in the workspace,
// with the list's visibility. Undefined until read and after a failed read,
// so the row shows no count rather than a wrong one.
export function useOpenRecommendationCount() {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: recommendationKeys.badge(scope),
    enabled,
    queryFn: ({ signal }) =>
      getRecommendationsBadge(api, scope.workspaceId, signal),
    select: (badge) => badge.open,
  }).data;
}
export function useRecommendation(id: string) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: recommendationKeys.detail(scope, id),
    enabled: enabled && Boolean(id),
    queryFn: ({ signal }) =>
      getRecommendation(api, scope.workspaceId, id, signal),
    refetchInterval: (query) =>
      query.state.data?.newestTest?.running === true ? TEST_REFRESH_MS : false,
  });
}
