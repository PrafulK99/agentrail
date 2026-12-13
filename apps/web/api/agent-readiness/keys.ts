import type { WorkspaceKeyScope } from '../workspace-scope';

export const readinessKeys = {
  all: ({ userId, orgId, workspaceId }: WorkspaceKeyScope) =>
    ['agent-readiness', userId, orgId, workspaceId] as const,
  settings: (scope: WorkspaceKeyScope) =>
    [...readinessKeys.all(scope), 'settings'] as const,
  // What lists the workspace's scans: every page of the history. Starting a
  // scan changes these.
  lists: (scope: WorkspaceKeyScope) =>
    [...readinessKeys.all(scope), 'lists'] as const,
  // One numbered page of the scan history.
  scans: (scope: WorkspaceKeyScope, page: number, pageSize: number) =>
    [...readinessKeys.lists(scope), 'scans', page, pageSize] as const,
  // Everything read about one scan: its detail, its evidence and its
  // resource map.
  scan: (scope: WorkspaceKeyScope, scanId: string) =>
    [...readinessKeys.all(scope), 'scan', scanId] as const,
  evidence: (scope: WorkspaceKeyScope, scanId: string, evidenceId: string) =>
    [...readinessKeys.scan(scope, scanId), 'evidence', evidenceId] as const,
  // The map's counts and host groups for a filter, then one host's pages.
  resourceMap: (
    scope: WorkspaceKeyScope,
    scanId: string,
    filters: { fetched: boolean | undefined; q: string },
    host: string | null,
  ) =>
    [
      ...readinessKeys.scan(scope, scanId),
      'resource-map',
      filters.fetched ?? 'all',
      filters.q,
      host,
    ] as const,
  comparison: (scope: WorkspaceKeyScope, from: string, to: string) =>
    [...readinessKeys.all(scope), 'comparison', from, to] as const,
};
