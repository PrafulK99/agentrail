import type { FeedbackProjectPageQuery } from '@agentrail/contracts';
import type { WorkspaceKeyScope } from '../workspace-scope';

export const feedbackKeys = {
  all: ({ userId, orgId, workspaceId }: WorkspaceKeyScope) =>
    ['feedback-projects', userId, orgId, workspaceId] as const,
  // Every page of the project list, whatever its filters or size.
  lists: (scope: WorkspaceKeyScope) =>
    [...feedbackKeys.all(scope), 'pages'] as const,
  page: (scope: WorkspaceKeyScope, query: FeedbackProjectPageQuery) =>
    [
      ...feedbackKeys.lists(scope),
      query.q ?? null,
      query.status ?? null,
      query.page,
      query.pageSize,
    ] as const,
  // A project, and below it what is read from it.
  project: (scope: WorkspaceKeyScope, projectId: string) =>
    [...feedbackKeys.all(scope), 'project', projectId] as const,
  reports: (scope: WorkspaceKeyScope, projectId: string, limit: number) =>
    [...feedbackKeys.project(scope, projectId), 'reports', limit] as const,
  secrets: (scope: WorkspaceKeyScope, projectId: string) =>
    [...feedbackKeys.project(scope, projectId), 'secrets'] as const,
  placements: (scope: WorkspaceKeyScope, projectId: string) =>
    [...feedbackKeys.project(scope, projectId), 'placements'] as const,
};
