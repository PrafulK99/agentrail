import {
  listSearchSchema,
  workflowListResponseSchema,
  workflowDetailSchema,
  workflowOptionsSchema,
  workflowDefinitionRequestSchema,
  workflowJobAddedSchema,
  workflowJobRequestSchema,
  workflowSurfaceRequestSchema,
  type SimulationSurface,
  workflowUpdateRequestSchema,
  workflowArchiveResponseSchema,
  workflowActionResponseSchema,
  workflowPauseRequestSchema,
  workflowPauseResponseSchema,
  type runScheduleStatusSchema,
  type WorkflowPauseRequest,
  type WorkflowSummary,
  type WorkflowDefinitionRequest,
  type WorkflowJobRequest,
  type WorkflowUpdateRequest,
} from '@agentrail/contracts';
import type { z } from 'zod';
import type { Api } from '../client';

export type RunScheduleStatus = z.infer<typeof runScheduleStatusSchema>;
/** The facet counts the list answers with, over every matching workflow. */
export type WorkflowListCounts = z.infer<
  typeof workflowListResponseSchema
>['counts'];
/** A last-attempt result as the list filters it; `none` before any attempt. */
export type WorkflowLastAttemptFilter = keyof WorkflowListCounts['lastAttempt'];
const basePath = (workspaceId: string) =>
  `/v1/workspaces/${encodeURIComponent(workspaceId)}/workflows`;
const workflowPath = (workspaceId: string, workflowId: string) =>
  `${basePath(workspaceId)}/${encodeURIComponent(workflowId)}`;
export interface WorkflowSearch {
  readonly q: string;
  readonly productKeys: readonly string[];
}

/** The list's server-side filters; each facet matches any of its choices. */
export interface WorkflowListFilters {
  readonly search?: WorkflowSearch;
  readonly product?: readonly string[];
  readonly surface?: readonly SimulationSurface[];
  readonly lastAttempt?: readonly WorkflowLastAttemptFilter[];
  readonly status?: readonly RunScheduleStatus[];
}

export function listWorkflows(
  api: Api,
  workspaceId: string,
  cursor: string,
  signal: AbortSignal,
  filters: WorkflowListFilters = {},
) {
  const query = new URLSearchParams({ limit: '50' });
  if (cursor) query.set('cursor', cursor);
  const { search } = filters;
  const q = search
    ? listSearchSchema.safeParse(search.q.slice(0, 300))
    : undefined;
  if (q?.success) {
    query.set('q', q.data);
    if (search && search.productKeys.length > 0)
      query.set('productKey', search.productKeys.join(','));
  }
  setChoices(query, 'product', filters.product);
  setChoices(query, 'surface', filters.surface);
  setChoices(query, 'lastAttempt', filters.lastAttempt);
  setChoices(query, 'status', filters.status);
  return api(
    `${basePath(workspaceId)}?${query.toString()}`,
    workflowListResponseSchema,
    { signal },
  );
}

function setChoices(
  query: URLSearchParams,
  name: string,
  choices: readonly string[] | undefined,
) {
  if (choices !== undefined && choices.length > 0)
    query.set(name, choices.join(','));
}

/**
 * Every workflow the filters match, following the cursor to the end, and the
 * facet counts the API computed over that whole set (every page carries the
 * same counts; the first page's are kept).
 */
export async function listWorkflowPages(
  api: Api,
  workspaceId: string,
  signal: AbortSignal,
  filters: WorkflowListFilters = {},
): Promise<{ items: WorkflowSummary[]; counts: WorkflowListCounts }> {
  const items: WorkflowSummary[] = [];
  const seen = new Set<string>();
  let cursor = '';
  let counts: WorkflowListCounts | undefined;
  for (;;) {
    const page = await listWorkflows(api, workspaceId, cursor, signal, filters);
    items.push(...page.items);
    counts ??= page.counts;
    if (!page.nextCursor || seen.has(page.nextCursor)) return { items, counts };
    seen.add(page.nextCursor);
    cursor = page.nextCursor;
  }
}

export const getWorkflow = (
  api: Api,
  workspaceId: string,
  workflowId: string,
  signal: AbortSignal,
) =>
  api(workflowPath(workspaceId, workflowId), workflowDetailSchema, { signal });
export const getWorkflowOptions = (
  api: Api,
  workspaceId: string,
  signal: AbortSignal,
  brandVaultVersionId: string | undefined,
) => {
  const query = new URLSearchParams();
  if (brandVaultVersionId !== undefined)
    query.set('brandVaultVersionId', brandVaultVersionId);
  return api(
    `${basePath(workspaceId)}/options?${query.toString()}`,
    workflowOptionsSchema,
    { signal },
  );
};
export const createWorkflow = (
  api: Api,
  workspaceId: string,
  input: WorkflowDefinitionRequest,
) =>
  api(basePath(workspaceId), workflowDetailSchema, {
    method: 'POST',
    body: workflowDefinitionRequestSchema.parse(input),
  });
/** A job in one sentence: its workflow on each surface chosen. */
export const addWorkflowJob = (
  api: Api,
  workspaceId: string,
  input: WorkflowJobRequest,
) =>
  api(`${basePath(workspaceId)}/jobs`, workflowJobAddedSchema, {
    method: 'POST',
    body: workflowJobRequestSchema.parse(input),
  });
export const updateWorkflow = (
  api: Api,
  workspaceId: string,
  workflowId: string,
  input: WorkflowUpdateRequest,
) =>
  api(workflowPath(workspaceId, workflowId), workflowDetailSchema, {
    method: 'PATCH',
    body: workflowUpdateRequestSchema.parse(input),
  });
export const archiveWorkflow = (
  api: Api,
  workspaceId: string,
  workflowId: string,
) =>
  api(workflowPath(workspaceId, workflowId), workflowArchiveResponseSchema, {
    method: 'DELETE',
  });

/** Moves the workflow's job to another surface of its product. */
export function changeWorkflowSurface(
  api: Api,
  workspaceId: string,
  workflowId: string,
  surface: SimulationSurface,
) {
  return api(
    `${workflowPath(workspaceId, workflowId)}/surface`,
    workflowDetailSchema,
    { method: 'PUT', body: workflowSurfaceRequestSchema.parse({ surface }) },
  );
}
/** Asks for the workflow's job to be tried again ("Try the job again"). */
export function regenerateWorkflow(
  api: Api,
  workspaceId: string,
  workflowId: string,
) {
  return api(
    `${workflowPath(workspaceId, workflowId)}/regenerate`,
    workflowActionResponseSchema,
    { method: 'POST' },
  );
}

/** Pauses or resumes the workflows' scheduled runs; Run now still runs them. */
export const pauseWorkflows = (
  api: Api,
  workspaceId: string,
  input: WorkflowPauseRequest,
) =>
  api(`${basePath(workspaceId)}/pause`, workflowPauseResponseSchema, {
    method: 'POST',
    body: workflowPauseRequestSchema.parse(input),
  });
