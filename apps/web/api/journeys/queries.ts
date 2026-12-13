'use client';

import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useTablePage } from '../table-page';
import { useWorkspaceScope } from '../workspace-scope';
import { journeyKeys } from './keys';
import {
  normalizeJourneyFilters,
  type JourneyFilterQuery,
} from '@agentrail/contracts';
import {
  getJourneyInspection,
  listJourneySources,
  type JourneySourceFilters,
  listJourneySteps,
  listJourneys,
} from './requests';

const SOURCE_PAGE_SIZE = 50;
const STEP_PAGE_SIZE = 100;

// The page of the Journeys table on screen, read again only by Refresh.
// `refresh` marks every page read as stale and reads the page on screen again
// when it is the first; from any other page, the table moves to the first,
// which is then read afresh, so the page left is not read on the way.
export function useJourneyPage(
  filters: JourneyFilterQuery,
  page: number,
  pageSize: number,
) {
  const client = useQueryClient();
  const { api, scope, enabled } = useWorkspaceScope();
  const query = useTablePage({
    queryKey: journeyKeys.page(
      scope,
      normalizeJourneyFilters(filters),
      page,
      pageSize,
    ),
    enabled,
    read: (signal) =>
      listJourneys(api, scope.workspaceId, { page, pageSize }, signal, filters),
  });
  return {
    ...query,
    refresh: () =>
      client.invalidateQueries({
        queryKey: journeyKeys.pages(scope),
        refetchType: page === 1 ? 'active' : 'none',
      }),
  };
}

export function useJourneyInspection(journeyId: string) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: journeyKeys.inspection(scope, journeyId),
    enabled,
    queryFn: ({ signal }) =>
      getJourneyInspection(api, scope.workspaceId, journeyId, signal),
  });
}

// A journey's steps, a page at a time, under the representation being read.
// Pages stay as read: a new representation is the reader's to accept, and a
// refetch would reread every page in turn.
export function useJourneyStepPages(journeyId: string, representation: string) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useInfiniteQuery({
    queryKey: journeyKeys.stepPages(scope, journeyId, representation),
    enabled,
    refetchOnWindowFocus: false,
    refetchOnMount: false,
    refetchOnReconnect: false,
    initialPageParam: '',
    queryFn: ({ pageParam, signal }) =>
      listJourneySteps(
        api,
        scope.workspaceId,
        journeyId,
        STEP_PAGE_SIZE,
        pageParam,
        signal,
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
}

// Only an Admin may list the workspace's sources; a Member's screen never asks.
// The list is read again whenever the page regains focus, so a source flips
// to receiving after its first event without the page polling.
export function useJourneySourcePages(
  admin: boolean,
  filters: JourneySourceFilters = {},
) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useInfiniteQuery({
    queryKey: journeyKeys.sourcePages(scope, SOURCE_PAGE_SIZE, filters),
    enabled: enabled && admin,
    initialPageParam: '',
    refetchOnWindowFocus: 'always',
    queryFn: ({ pageParam, signal }) =>
      listJourneySources(
        api,
        scope.workspaceId,
        SOURCE_PAGE_SIZE,
        pageParam,
        signal,
        filters,
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
}
