import {
  simulationCompetitorComparisonSchema,
  type SimulationCompetitorComparisonQuery,
  simulationAnalyticsContextSchema,
  simulationAnalyticsReportSchema,
  simulationEfficiencySchema,
  simulationPlacesSchema,
  type SimulationAnalyticsFilter,
  type AnalyticsMetric,
  type SimulationAnalyticsReportQuery,
  type SimulationEfficiencyQuery,
  type SimulationPlacesQuery,
} from '@agentrail/contracts';
import type { Api } from '../client';
function path(workspaceId: string, operation: string, query: object) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query))
    if (value !== undefined)
      params.set(key, Array.isArray(value) ? value.join(',') : String(value));
  return `/v1/workspaces/${encodeURIComponent(workspaceId)}/simulation-analytics/${operation}?${params.toString()}`;
}
export const readAnalyticsContext = (
  api: Api,
  workspaceId: string,
  filter: SimulationAnalyticsFilter,
  signal: AbortSignal,
) =>
  api(path(workspaceId, 'context', filter), simulationAnalyticsContextSchema, {
    signal,
  });
/** The report's filter, and the metric families the caller reads. */
export type AnalyticsReportRequest = SimulationAnalyticsReportQuery & {
  readonly metrics: readonly AnalyticsMetric[];
};
export const readAnalyticsReport = (
  api: Api,
  workspaceId: string,
  filter: AnalyticsReportRequest,
  signal: AbortSignal,
) =>
  api(path(workspaceId, 'report', filter), simulationAnalyticsReportSchema, {
    signal,
  });
export const readEfficiency = (
  api: Api,
  workspaceId: string,
  query: SimulationEfficiencyQuery,
  signal: AbortSignal,
) =>
  api(path(workspaceId, 'efficiency', query), simulationEfficiencySchema, {
    signal,
  });

export const readPlaces = (
  api: Api,
  workspaceId: string,
  query: SimulationPlacesQuery,
  signal: AbortSignal,
) =>
  api(path(workspaceId, 'places', query), simulationPlacesSchema, { signal });

export const readCompetitorComparison = (
  api: Api,
  workspaceId: string,
  query: SimulationCompetitorComparisonQuery,
  signal: AbortSignal,
) =>
  api(
    path(workspaceId, 'competitor-comparison', query),
    simulationCompetitorComparisonSchema,
    { signal },
  );
