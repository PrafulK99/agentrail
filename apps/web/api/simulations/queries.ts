'use client';

import {
  simulationRenderedKindSchema,
  type SimulationRunSummaryQuery,
} from '@agentrail/contracts';
import { useEffect, useRef } from 'react';
import {
  hashKey,
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  type QueryKey,
} from '@tanstack/react-query';
import { hasBlockingQueryError } from '../query-state';
import { useWorkspaceScope } from '../workspace-scope';
import {
  simulationKeys,
  type ExecutionFilters,
  type ExecutionWindow,
} from './keys';
import { isGoing, readLiveLog, type LiveLog } from './live-log';
import {
  getSimulationSummary,
  getDiff,
  getDiffFile,
  getLiveLog,
  getLogs,
  getNetwork,
  getRunHeader,
  getBrowserFile,
  getRunJourney,
  getRunResults,
  getSessionFile,
  listAttempts,
  listExecutionAgentModels,
  listExecutionPage,
  listExecutionRepositories,
  getSimulationSettings,
  listStarterRepositories,
} from './requests';
import { TABLE_PAGE_STALE_MS, useTablePage } from '../table-page';

// How often a list showing a waiting or running execution is read again.
const EXECUTION_POLL_MS = 5_000;
const LOG_PAGE_SIZE = 100;
// How often a running run's log so far is read again: the runner writes it
// every ten seconds.
const LIVE_LOG_POLL_MS = 10_000;
// The live route's largest page: a page opened mid-run reads all the rows so
// far in as few requests as it can, each of which renders the whole session.
const LIVE_LOG_PAGE_SIZE = 500;

export function useStarterRepositories() {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: simulationKeys.starterRepositories(scope),
    enabled,
    queryFn: ({ signal }) => listStarterRepositories(api, signal),
    staleTime: TABLE_PAGE_STALE_MS,
    refetchOnWindowFocus: false,
    select: (response) => response.items,
  });
}

export function useSimulationSettings() {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: simulationKeys.settings(scope),
    enabled,
    queryFn: ({ signal }) =>
      getSimulationSettings(api, scope.workspaceId, signal),
  });
}

// The page of the Executions table on screen. A waiting or running run
// changes state on its own, so the page is read again while it shows one.
export function useExecutionPage(input: {
  filters: ExecutionFilters;
  search: string;
  page: number;
  pageSize: number;
  window?: ExecutionWindow;
  recording?: 'browser';
}) {
  const client = useQueryClient();
  const { api, scope, enabled } = useWorkspaceScope();
  const queryKey = simulationKeys.executions(scope, input);
  const query = useTablePage({
    queryKey,
    enabled,
    read: (signal) => listExecutionPage(api, scope.workspaceId, input, signal),
    poll: (page) =>
      page.items.some((item) => item.state !== 'ended')
        ? EXECUTION_POLL_MS
        : false,
  });
  // The cards' counts are read again only when a read of this same page finds
  // a run's state changed: polling reads the page on screen, nothing else.
  const states = useRef<{ key: string; states: string } | undefined>(undefined);
  const key = hashKey(queryKey);
  const shown =
    query.data === undefined || query.isPlaceholderData
      ? undefined
      : query.data.items
          .map((item) => `${item.runId}:${item.status}`)
          .join(',');
  useEffect(() => {
    if (shown === undefined) return;
    const previous = states.current;
    states.current = { key, states: shown };
    if (previous?.key !== key || previous.states === shown) return;
    void client.invalidateQueries({
      queryKey: simulationKeys.summaries(scope),
    });
  }, [client, key, scope, shown]);
  return query;
}

export function useExecutionRepositories(read = true) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: simulationKeys.repositories(scope),
    enabled: enabled && read,
    queryFn: ({ signal }) =>
      listExecutionRepositories(api, scope.workspaceId, signal),
    select: (response) => response.items,
  });
}

export function useExecutionAgentModels() {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: simulationKeys.executionAgentModels(scope),
    enabled,
    queryFn: ({ signal }) =>
      listExecutionAgentModels(api, scope.workspaceId, signal),
    select: (response) => response.items,
  });
}

// Read again every five seconds until the run ends: its stages, attempt and
// usage change on their own while it goes.
export function useRunHeader(runId: string) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: simulationKeys.run(scope, runId),
    enabled,
    queryFn: ({ signal }) =>
      getRunHeader(api, scope.workspaceId, runId, signal),
    // A run that cannot be read at all (none here, or not an id) is not
    // asked for again.
    refetchInterval: (query) =>
      query.state.data === undefined
        ? query.state.status === 'error'
          ? false
          : EXECUTION_POLL_MS
        : query.state.data.execution.state === 'ended'
          ? false
          : EXECUTION_POLL_MS,
  });
}

// Read again while the run goes, and until no attempt is left running, so
// the one that ended last is read with its ending.
export function useRunAttempts(runId: string, going: boolean) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: simulationKeys.attempts(scope, runId),
    enabled,
    queryFn: ({ signal }) =>
      listAttempts(api, scope.workspaceId, runId, signal),
    select: (response) => response.attempts,
    refetchInterval: (query) =>
      going || query.state.data?.attempts.some((one) => one.endedAt === null)
        ? EXECUTION_POLL_MS
        : false,
  });
}

// The running attempt's log so far, read again every ten seconds while the
// run waits or runs. Each read adds the rows after the last one held.
export function useRunLiveLog(runId: string) {
  const { api, scope, enabled } = useWorkspaceScope();
  const cache = useQueryClient();
  const queryKey = simulationKeys.live(scope, runId);
  return useQuery({
    queryKey,
    enabled,
    queryFn: ({ signal }) =>
      readLiveLog(cache.getQueryData<LiveLog>(queryKey), (fromSeq) =>
        getLiveLog(
          api,
          scope.workspaceId,
          runId,
          { fromSeq, limit: LIVE_LOG_PAGE_SIZE },
          signal,
        ),
      ),
    refetchInterval: (query) =>
      query.state.data && !isGoing(query.state.data.status)
        ? false
        : LIVE_LOG_POLL_MS,
  });
}

// Paged by the stored lines' own positions, which never move.
export function useRunLogPages(
  runId: string,
  attempt: number | undefined,
  kinds: readonly string[] | undefined,
) {
  const { api, scope, enabled } = useWorkspaceScope();
  const queryKey = simulationKeys.record(scope, runId, 'logs', attempt, kinds);
  return useInfiniteQuery({
    queryKey,
    enabled,
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) =>
      getLogs(
        api,
        scope.workspaceId,
        runId,
        { attempt, kinds, fromSeq: pageParam, limit: LOG_PAGE_SIZE },
        signal,
      ),
    getNextPageParam: (page) => page.nextSeq ?? undefined,
    // While other kinds of the same attempt load, its rows stay on screen, so
    // the log never collapses under its reader. Another attempt, run or
    // workspace never lends its rows.
    placeholderData: (previous, previousQuery) =>
      previousQuery && sameRecord(previousQuery.queryKey, queryKey)
        ? previous
        : undefined,
  });
}

// The attempt's network record, paged by its own line numbers. The log reads
// it only while network activity is shown there; the Network tab always.
export function useRunNetworkPages(
  runId: string,
  attempt: number | undefined,
  wanted = true,
) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useInfiniteQuery({
    queryKey: simulationKeys.record(scope, runId, 'network', attempt),
    enabled: enabled && wanted,
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) =>
      getNetwork(
        api,
        scope.workspaceId,
        runId,
        { attempt, fromSeq: pageParam, limit: LOG_PAGE_SIZE },
        signal,
      ),
    getNextPageParam: (page) => page.nextSeq ?? undefined,
  });
}

// The whole network record of an attempt, for placing among the log's rows:
// every page is read before any of it is given, since a lookup not yet read
// could belong anywhere. The Network tab's own pages, so neither reads it
// twice. A record already read stays when reading it again fails, with that
// error beside it; a read that fails before the record is whole has nothing
// to give.
export function useWholeRunNetwork(
  runId: string,
  attempt: number | undefined,
  wanted: boolean,
) {
  const pages = useRunNetworkPages(runId, attempt, wanted);
  const { fetchNextPage } = pages;
  const more =
    wanted &&
    pages.hasNextPage &&
    !pages.isFetchingNextPage &&
    !pages.isFetchNextPageError;
  useEffect(() => {
    if (more) void fetchNextPage();
  }, [more, fetchNextPage]);
  const retry = () => void pages.refetch();
  const loaded = pages.data?.pages ?? [];
  const [first] = loaded;
  if (hasBlockingQueryError(pages) || (pages.isError && pages.hasNextPage))
    return { kind: 'failed' as const, error: pages.error, retry };
  if (first && 'unavailable' in first)
    return { kind: 'unavailable' as const, reason: first.unavailable };
  if (!first || pages.hasNextPage) return { kind: 'loading' as const };
  return {
    kind: 'read' as const,
    rows: loaded.flatMap((page) => page.rows),
    refreshError: pages.isError ? pages.error : null,
    retry,
  };
}

// Two log keys for the same attempt, whatever kinds each shows.
function sameRecord(one: QueryKey, other: QueryKey) {
  return hashKey(one.slice(0, -1)) === hashKey(other.slice(0, -1));
}

// `stored`: the attempt shown has ended, so it has a record to read. A read
// made while it ran would only say so, and stay cached after it ended.
export function useRunDiff(
  runId: string,
  attempt: number | undefined,
  stored: boolean,
) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: simulationKeys.record(scope, runId, 'diff', attempt),
    enabled: enabled && stored,
    queryFn: ({ signal }) =>
      getDiff(api, scope.workspaceId, runId, attempt, signal),
  });
}

// An ended attempt's journey, read only while its tab is shown: the API works
// it out from the whole record each time it is asked.
export function useRunJourney(
  runId: string,
  attempt: number | undefined,
  shown: boolean,
) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: simulationKeys.record(scope, runId, 'journey', attempt),
    enabled: enabled && shown,
    queryFn: ({ signal }) =>
      getRunJourney(api, scope.workspaceId, runId, attempt, signal),
  });
}

// When the log line `seq` of an attempt was written, in milliseconds; null
// when the record holds no such line. Every kind is asked for, so the line
// is the first row whatever its kind. A stored line never changes.
export function useLineTime(
  runId: string,
  attempt: number,
  seq: number | undefined,
) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: simulationKeys.lineTime(scope, runId, attempt, seq ?? -1),
    enabled: enabled && seq !== undefined,
    queryFn: ({ signal }) =>
      getLogs(
        api,
        scope.workspaceId,
        runId,
        {
          attempt,
          kinds: simulationRenderedKindSchema.options,
          fromSeq: seq ?? 0,
          limit: 1,
        },
        signal,
      ),
    staleTime: Number.POSITIVE_INFINITY,
    select: (page) => {
      const row = page.rows[0];
      return row !== undefined && row.seq === seq ? Date.parse(row.at) : null;
    },
  });
}

// One file's part of the patch, read only when that file is opened: a patch
// has no ceiling on its size.
export function useRunDiffFile(
  runId: string,
  attempt: number | undefined,
  path: string,
) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: simulationKeys.diffFile(scope, runId, attempt, path),
    enabled,
    queryFn: ({ signal }) =>
      getDiffFile(api, scope.workspaceId, runId, attempt, path, signal),
  });
}

// Read only when asked for: a stored tool result can be large.
export function useSessionFile(
  runId: string,
  attempt: number | undefined,
  path: string,
) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: simulationKeys.sessionFile(scope, runId, attempt, path),
    enabled,
    queryFn: ({ signal }) =>
      getSessionFile(api, scope.workspaceId, runId, attempt, path, signal),
  });
}

/**
 * One file of the attempt's browser part, read only once a screen asks for
 * it (`enabled`): a video is read once when the replay opens, a screenshot
 * when it is shown or about to be. `release` drops the file from memory as
 * soon as nothing shows it, as a video should be.
 */
export function useBrowserFile(
  runId: string,
  attempt: number | undefined,
  path: string | undefined,
  options: { enabled: boolean; release?: boolean },
) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: simulationKeys.browserFile(scope, runId, attempt, path ?? ''),
    enabled: enabled && options.enabled && path !== undefined,
    staleTime: Infinity,
    ...(options.release === true ? { gcTime: 0 } : {}),
    queryFn: ({ signal }) =>
      getBrowserFile(
        api,
        scope.workspaceId,
        runId,
        attempt,
        path ?? '',
        signal,
      ),
  });
}

export function useRunResults(runId: string, attempt: number | undefined) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: simulationKeys.record(scope, runId, 'results', attempt),
    enabled,
    queryFn: ({ signal }) =>
      getRunResults(api, scope.workspaceId, runId, attempt, signal),
  });
}

// `keepPrevious`: counts already shown stay on screen while counts for new
// filters are read, as the Executions cards do when a search settles.
export function useSimulationSummary(
  filter: SimulationRunSummaryQuery,
  // `read: false` waits, as the Executions filter sheet does until it opens.
  options: { keepPrevious?: boolean; read?: boolean } = {},
) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: simulationKeys.summary(scope, filter),
    enabled: enabled && options.read !== false,
    queryFn: ({ signal }) =>
      getSimulationSummary(api, scope.workspaceId, filter, signal),
    ...(options.keepPrevious === true
      ? { placeholderData: keepPreviousData }
      : {}),
  });
}
