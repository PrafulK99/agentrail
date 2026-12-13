import type { WorkspaceKeyScope } from '../workspace-scope';
export const scenarioKeys = {
  all: ({ userId, orgId, workspaceId }: WorkspaceKeyScope) =>
    ['scenarios', userId, orgId, workspaceId] as const,
  creates: (scope: WorkspaceKeyScope) =>
    [...scenarioKeys.all(scope), 'create'] as const,
  complete: (scope: WorkspaceKeyScope) =>
    [...scenarioKeys.all(scope), 'complete'] as const,
  // The standalone scenarios one search and filter set matches.
  unassigned: (scope: WorkspaceKeyScope, filters: string) =>
    [...scenarioKeys.all(scope), 'unassigned', filters] as const,
  detail: (scope: WorkspaceKeyScope, id: string) =>
    [...scenarioKeys.all(scope), 'detail', id] as const,
  options: (scope: WorkspaceKeyScope) =>
    [...scenarioKeys.all(scope), 'options'] as const,
};
