import type { WorkspaceKeyScope } from '../workspace-scope';

export const settingsOverviewKeys = {
  // Every person's and workspace's counts, for a write that changes them.
  prefix: ['settings-overview'] as const,
  // The workspace's setup counts: members, connected agents, sources,
  // plugins and feedback projects.
  all: ({ userId, orgId, workspaceId }: WorkspaceKeyScope) =>
    [...settingsOverviewKeys.prefix, userId, orgId, workspaceId] as const,
};
