'use client';
import {
  keepPreviousData,
  queryOptions,
  useQuery,
} from '@tanstack/react-query';
import { useWorkspaceScope } from '../workspace-scope';
import { workflowKeys } from './keys';
import {
  getWorkflow,
  getWorkflowOptions,
  listWorkflowPages,
  listWorkflows,
  type WorkflowListFilters,
} from './requests';
const WORKFLOW_REFRESH_MS = 5_000;
/**
 * Every workflow, unfiltered. `awaiting`: a workflow just created; the list
 * keeps refreshing until it holds it.
 */
export function useAllWorkflows(awaiting?: string) {
  return useQuery({
    ...useWorkflowListOptions({}, awaiting),
    select: (list) => list.items,
  });
}

/**
 * The workflows the filters match, every page of them, with the facet counts
 * the API computed over the whole matching set. With no filters this is the
 * same read as `useAllWorkflows`, so the two share one request.
 */
export function useWorkflowList(filters: WorkflowListFilters) {
  return useQuery({
    ...useWorkflowListOptions(filters, undefined),
    // A changed filter keeps the last rows on screen until its answer lands.
    placeholderData: keepPreviousData,
  });
}

function useWorkflowListOptions(
  filters: WorkflowListFilters,
  awaiting: string | undefined,
) {
  const { api, scope, enabled } = useWorkspaceScope();
  return queryOptions({
    queryKey: workflowKeys.list(scope, listKey(filters)),
    enabled,
    queryFn: ({ signal }) =>
      listWorkflowPages(api, scope.workspaceId, signal, filters),
    refetchInterval: (query) =>
      awaiting !== undefined &&
      query.state.data !== undefined &&
      !query.state.data.items.some(({ id }) => id === awaiting)
        ? WORKFLOW_REFRESH_MS
        : false,
  });
}

/** One key per distinct filter set, whatever order its choices came in. */
function listKey(filters: WorkflowListFilters): string {
  const sorted = (values: readonly string[] | undefined) =>
    [...(values ?? [])].sort().join(',');
  const q = filters.search?.q.trim() ?? '';
  return JSON.stringify([
    q,
    q ? sorted(filters.search?.productKeys) : '',
    sorted(filters.product),
    sorted(filters.surface),
    sorted(filters.lastAttempt),
    sorted(filters.status),
  ]);
}
// The command palette's workflow results: the server's first page of matches
// for the search, read only once there is something to search for.
export function useWorkflowMatches(q: string) {
  const { api, scope, enabled } = useWorkspaceScope();
  const needle = q.trim();
  return useQuery({
    queryKey: workflowKeys.matches(scope, needle),
    enabled: enabled && needle.length > 0,
    queryFn: ({ signal }) =>
      listWorkflows(api, scope.workspaceId, '', signal, {
        search: { q: needle, productKeys: [] },
      }),
    select: (page) => page.items,
  });
}
export function useWorkflow(workflowId: string) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: workflowKeys.detail(scope, workflowId),
    refetchInterval: WORKFLOW_REFRESH_MS,
    enabled,
    queryFn: ({ signal }) =>
      getWorkflow(api, scope.workspaceId, workflowId, signal),
  });
}
export function useWorkflowOptions(brandVaultVersionId: string | undefined) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: workflowKeys.options(scope, brandVaultVersionId),
    enabled,
    queryFn: ({ signal }) =>
      getWorkflowOptions(api, scope.workspaceId, signal, brandVaultVersionId),
  });
}
