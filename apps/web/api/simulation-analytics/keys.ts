import type { WorkspaceKeyScope } from '../workspace-scope';
export const simulationAnalyticsKeys = {
  all: ({ userId, orgId, workspaceId }: WorkspaceKeyScope) =>
    ['simulation-analytics', userId, orgId, workspaceId] as const,
  read: (scope: WorkspaceKeyScope, operation: string, filter: object) =>
    [...simulationAnalyticsKeys.all(scope), operation, filter] as const,
};
