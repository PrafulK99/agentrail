import type { WorkspaceKeyScope } from '../workspace-scope';
export const vaultKeys = {
  all: ({ userId, orgId, workspaceId }: WorkspaceKeyScope) =>
    ['brand-vault', userId, orgId, workspaceId] as const,
  read: (scope: WorkspaceKeyScope, resource: string, id?: string) =>
    [...vaultKeys.all(scope), 'read', resource, id] as const,
  researchRequests: (scope: WorkspaceKeyScope) =>
    [...vaultKeys.writes(scope), 'research'] as const,
  writes: (scope: WorkspaceKeyScope) =>
    [...vaultKeys.all(scope), 'write'] as const,
};
