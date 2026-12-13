'use client';
import { useQuery, useInfiniteQuery } from '@tanstack/react-query';
import type {
  SimulationCompetitorComparisonQuery,
  SimulationAnalyticsContext,
  SimulationAnalyticsFilter,
  SimulationEfficiencyQuery,
  SimulationPlacesQuery,
} from '@agentrail/contracts';
import { useWorkspaceScope } from '../workspace-scope';
import { simulationAnalyticsKeys as keys } from './keys';
import {
  readCompetitorComparison,
  readAnalyticsContext,
  readAnalyticsReport,
  type AnalyticsReportRequest,
  readEfficiency,
  readPlaces,
} from './requests';
export function useAnalyticsContext(filter: SimulationAnalyticsFilter) {
  const { api, scope, enabled } = useWorkspaceScope();
  const queryKey = keys.read(scope, 'context', filter);
  return useQuery<SimulationAnalyticsContext>({
    queryKey,
    // Keep controls mounted while this workspace's filters refresh.
    placeholderData: (previous, previousQuery) =>
      previousQuery &&
      keys
        .all(scope)
        .every((part, index) => previousQuery.queryKey[index] === part)
        ? previous
        : undefined,
    enabled,
    queryFn: ({ signal }) =>
      readAnalyticsContext(api, scope.workspaceId, filter, signal),
  });
}
/** The report, with only the metric families the caller reads; they are part of its key. */
export function useAnalyticsReport(filter: AnalyticsReportRequest) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: keys.read(scope, 'report', filter),
    enabled,
    queryFn: ({ signal }) =>
      readAnalyticsReport(api, scope.workspaceId, filter, signal),
  });
}
/** Median product steps per done run per ask and agent, and over time (optimisation). */
export function useEfficiency(query: SimulationEfficiencyQuery) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: keys.read(scope, 'efficiency', query),
    enabled,
    queryFn: ({ signal }) =>
      readEfficiency(api, scope.workspaceId, query, signal),
  });
}

/** One ask's places, bytes and docs read against not, per agent (optimisation). */
export function usePlaces(query: SimulationPlacesQuery) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: keys.read(scope, 'places', query),
    enabled,
    queryFn: ({ signal }) => readPlaces(api, scope.workspaceId, query, signal),
  });
}

type CompetitorFilter = Omit<
  SimulationCompetitorComparisonQuery,
  'cursor' | 'limit'
>;

/**
 * The comparison for a period, agent, scenario kind and product; with a
 * `competitorKey`, only that competitor's quotes. `wanted` false sends nothing.
 */
export function useCompetitorComparison(
  filter: CompetitorFilter,
  wanted = true,
) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useInfiniteQuery({
    queryKey: keys.read(scope, 'competitor-comparison', filter),
    enabled: enabled && wanted,
    initialPageParam: '',
    queryFn: ({ signal, pageParam }) =>
      readCompetitorComparison(
        api,
        scope.workspaceId,
        { ...filter, limit: 50, ...(pageParam ? { cursor: pageParam } : {}) },
        signal,
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
}
