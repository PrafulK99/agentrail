'use client';

import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
} from '@tanstack/react-query';
import { useTablePage } from '../table-page';
import { useWorkspaceScope } from '../workspace-scope';
import { readinessKeys } from './keys';
import {
  compareReadinessScans,
  getReadinessEvidence,
  getReadinessResourceMap,
  getReadinessScan,
  getReadinessSettings,
  listReadinessScans,
  type ResourceMapFilters,
} from './requests';

// The newest scans the overview reads its score and status from.
const RECENT_SCANS = 50;
const MAP_PAGE_SIZE = 50;
// How often a scan still waiting, running or being scored is read again.
const SCAN_POLL_MS = 5_000;

export function useReadinessSettings() {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: readinessKeys.settings(scope),
    enabled,
    queryFn: ({ signal }) =>
      getReadinessSettings(api, scope.workspaceId, signal),
  });
}

// One numbered page of the scan history. A scan that has not ended changes
// state on its own, so the page is read again while it shows one.
export function useReadinessScanPage(page: number, pageSize: number) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useTablePage({
    queryKey: readinessKeys.scans(scope, page, pageSize),
    enabled,
    read: (signal) =>
      listReadinessScans(api, scope.workspaceId, { page, pageSize }, signal),
    poll: (shown) =>
      shown.items.some((scan) => scan.state !== 'ended') ? SCAN_POLL_MS : false,
  });
}

// The newest scans, for the score and the status above the history: the
// latest score, the one it moved from, and a scan in progress are among them.
export function useRecentReadinessScans() {
  return useReadinessScanPage(1, RECENT_SCANS);
}

export function useReadinessScan(scanId: string) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: readinessKeys.scan(scope, scanId),
    enabled,
    queryFn: ({ signal }) =>
      getReadinessScan(api, scope.workspaceId, scanId, signal),
    refetchInterval: (query) =>
      query.state.data && query.state.data.scan.state !== 'ended'
        ? SCAN_POLL_MS
        : false,
  });
}

// Only a scored scan has a map, and a scored result never changes, so a map
// read once is never read again: not on a timer, and not when the tab regains
// focus, which would read the whole result again.
const mapReadOnce = { staleTime: Infinity } as const;

// The map's counts, host groups and completeness for a filter. The rows are
// read per host, so this read asks for one row only.
export function useReadinessResourceMapSummary(
  scanId: string,
  filters: ResourceMapFilters,
) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: readinessKeys.resourceMap(scope, scanId, filters, null),
    enabled,
    ...mapReadOnce,
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) =>
      getReadinessResourceMap(
        api,
        scope.workspaceId,
        scanId,
        { ...filters, host: undefined, limit: 1, cursor: '' },
        signal,
      ),
  });
}

// One host's pages, a page of rows at a time, read once its group opens.
export function useReadinessResourceMapHost(
  scanId: string,
  host: string,
  filters: ResourceMapFilters,
  open: boolean,
) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useInfiniteQuery({
    queryKey: readinessKeys.resourceMap(scope, scanId, filters, host),
    enabled: enabled && open,
    ...mapReadOnce,
    initialPageParam: '',
    queryFn: ({ pageParam, signal }) =>
      getReadinessResourceMap(
        api,
        scope.workspaceId,
        scanId,
        { ...filters, host, limit: MAP_PAGE_SIZE, cursor: pageParam },
        signal,
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
}

// Read only once a finding's evidence is opened.
export function useReadinessEvidence(
  scanId: string,
  evidenceId: string | undefined,
) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: readinessKeys.evidence(scope, scanId, evidenceId ?? ''),
    enabled: enabled && evidenceId !== undefined,
    queryFn: ({ signal }) =>
      getReadinessEvidence(
        api,
        scope.workspaceId,
        scanId,
        evidenceId ?? '',
        signal,
      ),
  });
}

export function useReadinessComparison(from: string, to: string) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: readinessKeys.comparison(scope, from, to),
    enabled,
    queryFn: ({ signal }) =>
      compareReadinessScans(api, scope.workspaceId, from, to, signal),
  });
}
