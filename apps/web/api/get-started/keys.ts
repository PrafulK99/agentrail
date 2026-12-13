import type { WorkspaceKeyScope } from '../workspace-scope';

export const getStartedKeys = {
  checklist: ({ userId, orgId, workspaceId }: WorkspaceKeyScope) =>
    ['get-started', userId, orgId, workspaceId] as const,
};
