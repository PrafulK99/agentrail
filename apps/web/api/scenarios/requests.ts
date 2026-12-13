import {
  listSearchSchema,
  scenarioListResponseSchema,
  scenarioDetailSchema,
  scenarioOptionsSchema,
  scenarioWriteRequestSchema,
  scenarioUpdateRequestSchema,
  scenarioDeletionResponseSchema,
  scenarioArchiveRequestSchema,
  scenarioArchiveResponseSchema,
  scenarioBulkAgentModelsRequestSchema,
  scenarioBulkAgentModelsResponseSchema,
  scenarioPauseRequestSchema,
  scenarioPauseResponseSchema,
  type Scenario,
  type ScenarioArchiveRequest,
  type ScenarioBulkAgentModelsRequest,
  type ScenarioPauseRequest,
  type ScenarioWriteRequest,
  type ScenarioUpdateRequest,
} from '@agentrail/contracts';
import type { z } from 'zod';
import type { Api } from '../client';
const base = (workspaceId: string) =>
  `/v1/workspaces/${encodeURIComponent(workspaceId)}`;
const path = (workspaceId: string, id: string) =>
  `${base(workspaceId)}/scenarios/${encodeURIComponent(id)}`;
/** The standalone list's server-side search and filters. */
export interface ScenarioListFilters {
  readonly q?: string;
  readonly unassigned?: boolean;
  /** One surface, or `any` for standalone scenarios with none. */
  readonly surface?: ScenarioListSurface;
  readonly status?: readonly ('active' | 'paused')[];
}

/** The facet counts the list answers with, over every matching scenario. */
export type ScenarioListCounts = z.infer<
  typeof scenarioListResponseSchema
>['counts'];
export type ScenarioListSurface = keyof ScenarioListCounts['surface'];

const listScenarios = (
  api: Api,
  workspaceId: string,
  cursor: string,
  signal: AbortSignal,
  filters: ScenarioListFilters = {},
) => {
  const query = new URLSearchParams({ limit: '50' });
  if (cursor) query.set('cursor', cursor);
  const q = filters.q
    ? listSearchSchema.safeParse(filters.q.slice(0, 300))
    : undefined;
  if (q?.success) query.set('q', q.data);
  if (filters.unassigned) query.set('unassigned', 'true');
  if (filters.surface !== undefined) query.set('surface', filters.surface);
  if (filters.status !== undefined && filters.status.length > 0)
    query.set('status', filters.status.join(','));
  return api(
    `${base(workspaceId)}/scenarios?${query.toString()}`,
    scenarioListResponseSchema,
    { signal },
  );
};
/**
 * Every scenario the filters match, following the cursor to the end, and the
 * facet counts the API computed over that whole set (the first page's; every
 * page carries the same).
 */
export async function listScenarioPages(
  api: Api,
  workspaceId: string,
  signal: AbortSignal,
  filters: ScenarioListFilters = {},
): Promise<{ items: Scenario[]; counts: ScenarioListCounts }> {
  const items: Scenario[] = [];
  const seen = new Set<string>();
  let cursor = '';
  let counts: ScenarioListCounts | undefined;
  for (;;) {
    const page = await listScenarios(api, workspaceId, cursor, signal, filters);
    items.push(...page.items);
    counts ??= page.counts;
    if (!page.nextCursor) return { items, counts };
    if (seen.has(page.nextCursor))
      throw new Error('The scenario list repeated a page cursor.');
    seen.add(page.nextCursor);
    cursor = page.nextCursor;
  }
}
// Every scenario in the workspace, for counts and agents on Workflows.
export async function listAllScenarios(
  api: Api,
  workspaceId: string,
  signal: AbortSignal,
) {
  return (await listScenarioPages(api, workspaceId, signal)).items;
}
export const getScenario = (
  api: Api,
  workspaceId: string,
  id: string,
  signal: AbortSignal,
) => api(path(workspaceId, id), scenarioDetailSchema, { signal });
export const getScenarioOptions = (
  api: Api,
  workspaceId: string,
  signal: AbortSignal,
) =>
  api(`${base(workspaceId)}/scenario-options`, scenarioOptionsSchema, {
    signal,
  });
export const createScenario = (
  api: Api,
  workspaceId: string,
  input: ScenarioWriteRequest,
) =>
  api(`${base(workspaceId)}/scenarios`, scenarioDetailSchema, {
    method: 'POST',
    body: scenarioWriteRequestSchema.parse(input),
  });
export const updateScenario = (
  api: Api,
  workspaceId: string,
  id: string,
  input: ScenarioUpdateRequest,
) =>
  api(path(workspaceId, id), scenarioDetailSchema, {
    method: 'PATCH',
    body: scenarioUpdateRequestSchema.parse(input),
  });
export const deleteScenario = (api: Api, workspaceId: string, id: string) =>
  api(path(workspaceId, id), scenarioDeletionResponseSchema, {
    method: 'DELETE',
  });
export const archiveScenarios = (
  api: Api,
  workspaceId: string,
  input: ScenarioArchiveRequest,
) =>
  api(`${base(workspaceId)}/scenarios/archive`, scenarioArchiveResponseSchema, {
    method: 'POST',
    body: scenarioArchiveRequestSchema.parse(input),
  });
/** Pauses or resumes the scenarios' scheduled runs; Run now still runs them. */
export const pauseScenarios = (
  api: Api,
  workspaceId: string,
  input: ScenarioPauseRequest,
) =>
  api(`${base(workspaceId)}/scenarios/pause`, scenarioPauseResponseSchema, {
    method: 'POST',
    body: scenarioPauseRequestSchema.parse(input),
  });
/** Sets the agent models of every scenario in the selection to exactly these. */
export const setScenarioAgentModels = (
  api: Api,
  workspaceId: string,
  input: ScenarioBulkAgentModelsRequest,
) =>
  api(
    `${base(workspaceId)}/scenarios/agent-models`,
    scenarioBulkAgentModelsResponseSchema,
    {
      method: 'PATCH',
      body: scenarioBulkAgentModelsRequestSchema.parse(input),
    },
  );
