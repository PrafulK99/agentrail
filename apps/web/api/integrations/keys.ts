import type { WorkspaceKeyScope } from '../workspace-scope';

export const integrationKeys = {
  all: ({ userId, orgId, workspaceId }: WorkspaceKeyScope) =>
    ['integrations', userId, orgId, workspaceId] as const,
  list: (scope: WorkspaceKeyScope) =>
    [...integrationKeys.all(scope), 'list'] as const,
  // The callbacks posted for the workspace, kept after the callback page has
  // gone so the Integrations page can show how the last one ended.
  callbacks: (scope: WorkspaceKeyScope) =>
    [...integrationKeys.all(scope), 'callbacks'] as const,
};
