import type { WorkspaceKeyScope } from '../workspace-scope';

export const askAgentrailKeys = {
  // Conversations are the signed-in person's own; the user is in every key
  // with the organization and workspace.
  all: ({ userId, orgId, workspaceId }: WorkspaceKeyScope) =>
    ['ask-agentrail', userId, orgId, workspaceId] as const,
  conversations: (scope: WorkspaceKeyScope) =>
    [...askAgentrailKeys.all(scope), 'conversations'] as const,
  // One conversation's view, read on from the last event held.
  events: (scope: WorkspaceKeyScope, conversationId: string) =>
    [...askAgentrailKeys.all(scope), 'events', conversationId] as const,
};
