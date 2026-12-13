import type { WorkspaceKeyScope } from '../workspace-scope';

export const sdkSetupKeys = {
  all: ({ userId, orgId, workspaceId }: WorkspaceKeyScope) =>
    ['sdk-setup', userId, orgId, workspaceId] as const,
  availability: (scope: WorkspaceKeyScope) =>
    [...sdkSetupKeys.all(scope), 'availability'] as const,
  github: (scope: WorkspaceKeyScope) =>
    [...sdkSetupKeys.all(scope), 'github'] as const,
  repositories: (scope: WorkspaceKeyScope) =>
    [...sdkSetupKeys.all(scope), 'repositories'] as const,
  plan: (scope: WorkspaceKeyScope) =>
    [...sdkSetupKeys.all(scope), 'plan'] as const,
  localPlan: (scope: WorkspaceKeyScope, planId: string, repositoryId: string) =>
    [...sdkSetupKeys.all(scope), 'local-plan', planId, repositoryId] as const,
};
