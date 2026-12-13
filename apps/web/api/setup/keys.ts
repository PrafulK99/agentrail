import type { WorkspaceKeyScope } from '../workspace-scope';

export const setupKeys = {
  progress: ({ userId, orgId, workspaceId }: WorkspaceKeyScope) =>
    ['setup', userId, orgId, workspaceId] as const,
};
