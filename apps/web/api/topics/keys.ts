import type { WorkspaceKeyScope } from '../workspace-scope';

export const topicKeys = {
  all: ({ userId, orgId, workspaceId }: WorkspaceKeyScope) =>
    ['topics', userId, orgId, workspaceId] as const,
  // One numbered page of the Topics table.
  page: (scope: WorkspaceKeyScope, page: number, pageSize: number) =>
    [...topicKeys.all(scope), 'page', page, pageSize] as const,
  complete: (scope: WorkspaceKeyScope) =>
    [...topicKeys.all(scope), 'complete'] as const,
};
