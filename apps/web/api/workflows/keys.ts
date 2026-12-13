import type { WorkspaceKeyScope } from '../workspace-scope';
export const workflowKeys = {
  all: ({ userId, orgId, workspaceId }: WorkspaceKeyScope) =>
    ['workflows', userId, orgId, workspaceId] as const,
  creates: (scope: WorkspaceKeyScope) =>
    [...workflowKeys.all(scope), 'create'] as const,
  // Every workflow a filter set matches; `{}` is the whole workspace.
  list: (scope: WorkspaceKeyScope, filters: string) =>
    [...workflowKeys.all(scope), 'list', filters] as const,
  // The first page of workflows matching a search, for the command palette.
  matches: (scope: WorkspaceKeyScope, q: string) =>
    [...workflowKeys.all(scope), 'matches', q] as const,
  detail: (scope: WorkspaceKeyScope, workflowId: string) =>
    [...workflowKeys.all(scope), 'detail', workflowId] as const,
  options: (
    scope: WorkspaceKeyScope,
    brandVaultVersionId: string | undefined,
  ) => [...workflowKeys.all(scope), 'options', brandVaultVersionId] as const,
};
