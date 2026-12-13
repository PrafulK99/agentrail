import type { WorkspaceKeyScope } from '../workspace-scope';
export const runAccessKeys = {
  list: (scope: WorkspaceKeyScope) => ['run-access', scope, 'list'] as const,
  surfaces: (scope: WorkspaceKeyScope) =>
    ['run-access', scope, 'surfaces'] as const,
  access: (scope: WorkspaceKeyScope) =>
    ['run-access', scope, 'access'] as const,
  writes: (scope: WorkspaceKeyScope) =>
    ['run-access', scope, 'writes'] as const,
};
