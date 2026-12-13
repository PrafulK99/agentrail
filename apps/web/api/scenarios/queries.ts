'use client';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useWorkspaceScope } from '../workspace-scope';
import { scenarioKeys } from './keys';
import {
  getScenario,
  getScenarioOptions,
  listAllScenarios,
  listScenarioPages,
  type ScenarioListFilters,
} from './requests';
export function useScenario(id: string) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: scenarioKeys.detail(scope, id),
    enabled: enabled && Boolean(id),
    queryFn: ({ signal }) => getScenario(api, scope.workspaceId, id, signal),
  });
}
export function useScenarioOptions() {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: scenarioKeys.options(scope),
    enabled,
    queryFn: ({ signal }) => getScenarioOptions(api, scope.workspaceId, signal),
  });
}
export function useAllScenarios() {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: scenarioKeys.complete(scope),
    enabled,
    queryFn: ({ signal }) => listAllScenarios(api, scope.workspaceId, signal),
  });
}
/**
 * The standalone scenarios the search and filters match, every page of them,
 * with the facet counts the API computed over the whole matching set.
 */
export function useUnassignedScenarios(
  filters: Omit<ScenarioListFilters, 'unassigned'>,
) {
  const { api, scope, enabled } = useWorkspaceScope();
  const q = filters.q?.trim() ?? '';
  const status = [...(filters.status ?? [])].sort();
  return useQuery({
    queryKey: scenarioKeys.unassigned(
      scope,
      JSON.stringify([q, filters.surface ?? '', status.join(',')]),
    ),
    enabled,
    queryFn: ({ signal }) =>
      listScenarioPages(api, scope.workspaceId, signal, {
        unassigned: true,
        ...(q ? { q } : {}),
        ...(filters.surface === undefined ? {} : { surface: filters.surface }),
        ...(status.length > 0 ? { status } : {}),
      }),
    // A changed filter keeps the last rows on screen until its answer lands.
    placeholderData: keepPreviousData,
  });
}
