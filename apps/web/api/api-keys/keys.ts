import type { WorkspaceKeyScope } from '../workspace-scope';

export const apiKeyKeys = {
  all: ({ userId, orgId, workspaceId }: WorkspaceKeyScope) =>
    ['api-keys', userId, orgId, workspaceId] as const,
  list: (scope: WorkspaceKeyScope) =>
    [...apiKeyKeys.all(scope), 'list'] as const,
};
