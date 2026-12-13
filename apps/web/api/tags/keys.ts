import type { TagPageQuery } from '@agentrail/contracts';
import type { WorkspaceKeyScope } from '../workspace-scope';

export const tagKeys = {
  all: ({ userId, orgId, workspaceId }: WorkspaceKeyScope) =>
    ['tags', userId, orgId, workspaceId] as const,
  // One numbered page of the Tags table.
  page: (scope: WorkspaceKeyScope, query: TagPageQuery) =>
    [
      ...tagKeys.all(scope),
      'page',
      query.group ?? null,
      query.sort,
      query.page,
      query.pageSize,
    ] as const,
  complete: (scope: WorkspaceKeyScope) =>
    [...tagKeys.all(scope), 'complete'] as const,
};
