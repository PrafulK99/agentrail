import type { WorkspaceKeyScope } from '../workspace-scope';
import type { RecommendationListFilters } from './requests';
export const recommendationKeys = {
  all: ({ userId, orgId, workspaceId }: WorkspaceKeyScope) =>
    ['recommendations', userId, orgId, workspaceId] as const,
  // Every recommendation matching the filters, with the server's facet counts.
  list: (
    scope: WorkspaceKeyScope,
    { status, stage, q, includeHitRuns }: RecommendationListFilters,
  ) =>
    [
      ...recommendationKeys.all(scope),
      'list',
      status ?? '',
      stage ?? '',
      q ?? '',
      includeHitRuns === true ? 'hitRuns' : '',
    ] as const,
  // The sidebar's count of open recommendations.
  badge: (scope: WorkspaceKeyScope) =>
    [...recommendationKeys.all(scope), 'badge'] as const,
  detail: (scope: WorkspaceKeyScope, id: string) =>
    [...recommendationKeys.all(scope), 'detail', id] as const,
};
