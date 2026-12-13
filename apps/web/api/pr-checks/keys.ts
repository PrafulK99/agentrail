import type { PrCheckListQuery } from '@agentrail/contracts';
import type { WorkspaceKeyScope } from '../workspace-scope';
export type PrCheckFilters = Pick<
  PrCheckListQuery,
  'conclusion' | 'repository'
>;
export const prCheckKeys = {
  all: ({ userId, orgId, workspaceId }: WorkspaceKeyScope) =>
    ['pr-checks', userId, orgId, workspaceId] as const,
  recent: (scope: WorkspaceKeyScope, filters: PrCheckFilters, since: string) =>
    [...prCheckKeys.all(scope), 'recent', filters, since] as const,
  pages: (scope: WorkspaceKeyScope, filters: PrCheckFilters) =>
    [...prCheckKeys.all(scope), 'pages', filters] as const,
  detail: (scope: WorkspaceKeyScope, id: string) =>
    [...prCheckKeys.all(scope), 'detail', id] as const,
  checkFile: (scope: WorkspaceKeyScope, repository: string) =>
    [...prCheckKeys.all(scope), 'check-file', repository] as const,
};
