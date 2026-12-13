'use client';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useWorkspaceScope } from '../workspace-scope';
import { prCheckKeys, type PrCheckFilters } from './keys';
import {
  getPrCheck,
  getPrCheckFileDraft,
  listPrChecks,
  listPrChecksSince,
} from './requests';
// How often a check still finding builds or testing is read again, as the
// executions pages read a waiting or running run (simulations/queries.ts).
const PR_CHECK_POLL_MS = 5_000;
// The checks the chart counts: those opened since the start of its first day.
export function useRecentPrChecks(filters: PrCheckFilters, since: Date) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: prCheckKeys.recent(scope, filters, since.toISOString()),
    enabled,
    queryFn: ({ signal }) =>
      listPrChecksSince(api, scope.workspaceId, filters, since, signal),
    // A check finding builds or testing ends on its own.
    refetchInterval: (query) =>
      query.state.data?.some((check) => check.state !== 'ended')
        ? PR_CHECK_POLL_MS
        : false,
  });
}
// The table's checks, newest first, a page at a time.
export function usePrCheckPages(filters: PrCheckFilters) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useInfiniteQuery({
    queryKey: prCheckKeys.pages(scope, filters),
    enabled,
    initialPageParam: '',
    queryFn: ({ pageParam, signal }) =>
      listPrChecks(api, scope.workspaceId, filters, pageParam, signal),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    // A check finding builds or testing ends on its own.
    refetchInterval: (query) =>
      query.state.data?.pages.some((page) =>
        page.items.some((check) => check.state !== 'ended'),
      )
        ? PR_CHECK_POLL_MS
        : false,
  });
}
// Read again every five seconds until the check ends: its builds, test and
// result arrive on their own while it finds builds and tests.
export function usePrCheck(id: string) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: prCheckKeys.detail(scope, id),
    enabled,
    queryFn: ({ signal }) => getPrCheck(api, scope.workspaceId, id, signal),
    refetchInterval: (query) =>
      query.state.data === undefined || query.state.data.state === 'ended'
        ? false
        : PR_CHECK_POLL_MS,
  });
}

// The drafted check file for one repository.
export function usePrCheckFileDraft(repository: string) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: prCheckKeys.checkFile(scope, repository),
    enabled,
    queryFn: ({ signal }) =>
      getPrCheckFileDraft(api, scope.workspaceId, repository, signal),
  });
}
