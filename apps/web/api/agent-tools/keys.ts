import type { WorkspaceKeyScope } from '../workspace-scope';

export const agentToolKeys = {
  all: ({ userId, orgId, workspaceId }: WorkspaceKeyScope) =>
    ['agent-tools', userId, orgId, workspaceId] as const,
  read: (scope: WorkspaceKeyScope, operation: string, query: object) =>
    [...agentToolKeys.all(scope), operation, query] as const,
};
