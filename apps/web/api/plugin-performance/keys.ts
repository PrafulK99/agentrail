import type { WorkspaceKeyScope } from '../workspace-scope';
import type { PerformanceWindowQuery } from '@agentrail/contracts';
export const performanceKeys = {
  all: ({ userId, orgId, workspaceId }: WorkspaceKeyScope) =>
    ['plugin-performance', userId, orgId, workspaceId] as const,
  creates: (scope: WorkspaceKeyScope, resource: string) =>
    [...performanceKeys.all(scope), 'creates', resource] as const,
  tracking: (scope: WorkspaceKeyScope, id: string) =>
    [...performanceKeys.all(scope), 'tracking', id] as const,
  namespaces: (scope: WorkspaceKeyScope) =>
    [...performanceKeys.all(scope), 'namespaces'] as const,
  plugins: (scope: WorkspaceKeyScope) =>
    [...performanceKeys.all(scope), 'plugins'] as const,
  plugin: (scope: WorkspaceKeyScope, id: string) =>
    [...performanceKeys.all(scope), 'plugin', id] as const,
  workflow: (
    scope: WorkspaceKeyScope,
    id: string,
    filter: Omit<PerformanceWindowQuery, 'limit'> & {
      trackingVersionId?: string;
    },
  ) => [...performanceKeys.all(scope), 'workflow', id, filter] as const,
  participation: (
    scope: WorkspaceKeyScope,
    id: string,
    filter: Omit<PerformanceWindowQuery, 'limit'>,
  ) => [...performanceKeys.all(scope), 'participation', id, filter] as const,
  attempt: (scope: WorkspaceKeyScope, id: string) =>
    [...performanceKeys.all(scope), 'attempt', id] as const,
};
