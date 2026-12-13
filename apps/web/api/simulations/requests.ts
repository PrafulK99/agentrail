import { z } from 'zod';
import {
  simulationRunSummaryResponseSchema,
  type SimulationRunSummaryQuery,
  simulationAttemptListResponseSchema,
  simulationDiffResponseSchema,
  simulationLiveLogResponseSchema,
  simulationLogsResponseSchema,
  simulationNetworkResponseSchema,
  simulationRunHeaderSchema,
  simulationRunResultsSchema,
  simulationExecutionPageSchema,
  simulationJourneyResponseSchema,
  simulationRunRepositoryListResponseSchema,
  simulationRunAgentModelListResponseSchema,
  simulationScenarioRunRequestSchema,
  simulationScenarioRunResponseSchema,
  simulationBulkRunRequestSchema,
  simulationBulkRunResponseSchema,
  type SimulationBulkRunRequest,
  simulationSettingsResponseSchema,
  simulationSettingsUpdateRequestSchema,
  starterRepositoryPageSchema,
  type SimulationScenarioRunRequest,
  type SimulationSettingsUpdateRequest,
} from '@agentrail/contracts';
import type { Api } from '../client';
import { pageQuery, readEveryPage } from '../table-page';
import { executionPageQuery } from './execution-page-query';

function basePath(workspaceId: string) {
  return `/v1/workspaces/${encodeURIComponent(workspaceId)}/simulations`;
}

// Our starter repositories, the same for every workspace, every page of
// them: a picker and a record page need the whole list to name one, and the
// Repositories table filters and sorts the whole catalogue by stack.
export async function listStarterRepositories(api: Api, signal: AbortSignal) {
  const items = await readEveryPage((page, pageSize) =>
    api(
      `/v1/simulation-starter-repositories?${pageQuery(page, pageSize).toString()}`,
      starterRepositoryPageSchema,
      { signal },
    ),
  );
  return { items };
}

export const getSimulationSettings = (
  api: Api,
  workspaceId: string,
  signal: AbortSignal,
) =>
  api(`${basePath(workspaceId)}/settings`, simulationSettingsResponseSchema, {
    signal,
  });

export const updateSimulationSettings = (
  api: Api,
  workspaceId: string,
  input: SimulationSettingsUpdateRequest,
) =>
  api(`${basePath(workspaceId)}/settings`, simulationSettingsResponseSchema, {
    method: 'PATCH',
    body: simulationSettingsUpdateRequestSchema.parse(input),
  });

// One run of one scenario now, on an agent model it runs on. A refusal comes
// back in the API's own words (why it cannot run), shown as it is.
export const runScenario = (
  api: Api,
  workspaceId: string,
  scenarioId: string,
  input: SimulationScenarioRunRequest,
) =>
  api(
    `/v1/workspaces/${encodeURIComponent(workspaceId)}/scenarios/${encodeURIComponent(scenarioId)}/runs`,
    simulationScenarioRunResponseSchema,
    {
      method: 'POST',
      body: simulationScenarioRunRequestSchema.parse(input),
    },
  );

// One numbered page of the workspace's runs; `search` is text the prompt
// contains, matched by the API. `window` is the date menu.
export const listExecutionPage = (
  api: Api,
  workspaceId: string,
  input: Parameters<typeof executionPageQuery>[0],
  signal: AbortSignal,
) =>
  api(
    `${basePath(workspaceId)}?${executionPageQuery(input).toString()}`,
    simulationExecutionPageSchema,
    { signal },
  );

export const listExecutionRepositories = (
  api: Api,
  workspaceId: string,
  signal: AbortSignal,
) =>
  api(
    `${basePath(workspaceId)}/repositories`,
    simulationRunRepositoryListResponseSchema,
    { signal },
  );

// The agent/models the workspace's runs used, whether or not the catalogue
// still offers them.
export const listExecutionAgentModels = (
  api: Api,
  workspaceId: string,
  signal: AbortSignal,
) =>
  api(
    `${basePath(workspaceId)}/agent-models`,
    simulationRunAgentModelListResponseSchema,
    { signal },
  );

function runPath(workspaceId: string, runId: string) {
  return `${basePath(workspaceId)}/${encodeURIComponent(runId)}`;
}

// Which attempt's record, when not the run's current one.
function attemptQuery(attempt: number | undefined) {
  const query = new URLSearchParams();
  if (attempt !== undefined) query.set('attempt', String(attempt));
  return query;
}

// A stored text file, or why this attempt has none.
const storedTextSchema = z.union([
  z.string(),
  z.object({ unavailable: z.string() }).strict(),
]);

export const getRunHeader = (
  api: Api,
  workspaceId: string,
  runId: string,
  signal: AbortSignal,
) => api(runPath(workspaceId, runId), simulationRunHeaderSchema, { signal });

export const listAttempts = (
  api: Api,
  workspaceId: string,
  runId: string,
  signal: AbortSignal,
) =>
  api(
    `${runPath(workspaceId, runId)}/attempts`,
    simulationAttemptListResponseSchema,
    { signal },
  );

export const getLogs = (
  api: Api,
  workspaceId: string,
  runId: string,
  input: {
    attempt: number | undefined;
    // Absent: the focused kinds.
    kinds: readonly string[] | undefined;
    fromSeq: number;
    limit: number;
  },
  signal: AbortSignal,
) => {
  const query = attemptQuery(input.attempt);
  query.set('fromSeq', String(input.fromSeq));
  query.set('limit', String(input.limit));
  if (input.kinds) query.set('kinds', input.kinds.join(','));
  return api(
    `${runPath(workspaceId, runId)}/logs?${query.toString()}`,
    simulationLogsResponseSchema,
    { signal },
  );
};

// The current attempt's rows so far, from `fromSeq` on, while the run goes.
// The kinds are the focused ones.
export const getLiveLog = (
  api: Api,
  workspaceId: string,
  runId: string,
  input: { fromSeq: number; limit: number },
  signal: AbortSignal,
) => {
  const query = new URLSearchParams({
    fromSeq: String(input.fromSeq),
    limit: String(input.limit),
  });
  return api(
    `${runPath(workspaceId, runId)}/logs/live?${query.toString()}`,
    simulationLiveLogResponseSchema,
    { signal },
  );
};

export const getNetwork = (
  api: Api,
  workspaceId: string,
  runId: string,
  input: { attempt: number | undefined; fromSeq: number; limit: number },
  signal: AbortSignal,
) => {
  const query = attemptQuery(input.attempt);
  query.set('fromSeq', String(input.fromSeq));
  query.set('limit', String(input.limit));
  return api(
    `${runPath(workspaceId, runId)}/network?${query.toString()}`,
    simulationNetworkResponseSchema,
    { signal },
  );
};

export const getDiff = (
  api: Api,
  workspaceId: string,
  runId: string,
  attempt: number | undefined,
  signal: AbortSignal,
) =>
  api(
    `${runPath(workspaceId, runId)}/diff?${attemptQuery(attempt).toString()}`,
    simulationDiffResponseSchema,
    { signal },
  );

// The attempt's journey, worked out from its record each time it is read, or why the attempt has none.
export const getRunJourney = (
  api: Api,
  workspaceId: string,
  runId: string,
  attempt: number | undefined,
  signal: AbortSignal,
) =>
  api(
    `${runPath(workspaceId, runId)}/journey?${attemptQuery(attempt).toString()}`,
    simulationJourneyResponseSchema,
    { signal },
  );

// One file's part of the attempt's patch, as stored.
export const getDiffFile = (
  api: Api,
  workspaceId: string,
  runId: string,
  attempt: number | undefined,
  path: string,
  signal: AbortSignal,
) => {
  const query = attemptQuery(attempt);
  query.set('path', path);
  return api(
    `${runPath(workspaceId, runId)}/diff/file?${query.toString()}`,
    storedTextSchema,
    { signal, accept: 'text' },
  );
};

export const getSessionFile = (
  api: Api,
  workspaceId: string,
  runId: string,
  attempt: number | undefined,
  path: string,
  signal: AbortSignal,
) => {
  const query = attemptQuery(attempt);
  query.set('path', path);
  return api(
    `${runPath(workspaceId, runId)}/session-files?${query.toString()}`,
    storedTextSchema,
    { signal, accept: 'text' },
  );
};

// One file of the attempt's browser part: its video or a screenshot.
export const getBrowserFile = (
  api: Api,
  workspaceId: string,
  runId: string,
  attempt: number | undefined,
  path: string,
  signal: AbortSignal,
) => {
  const query = attemptQuery(attempt);
  query.set('path', path);
  return api(
    `${runPath(workspaceId, runId)}/browser-files?${query.toString()}`,
    z.instanceof(Blob),
    { signal, accept: 'blob' },
  );
};

export const downloadWorkspace = (
  api: Api,
  workspaceId: string,
  runId: string,
  attempt: number | undefined,
) =>
  api(
    `${runPath(workspaceId, runId)}/workspace?${attemptQuery(attempt).toString()}`,
    z.instanceof(Blob),
    { accept: 'blob' },
  );

export const getRunResults = (
  api: Api,
  workspaceId: string,
  runId: string,
  attempt: number | undefined,
  signal: AbortSignal,
) =>
  api(
    `${runPath(workspaceId, runId)}/results?${attemptQuery(attempt).toString()}`,
    simulationRunResultsSchema,
    { signal },
  );

export function getSimulationSummary(
  api: Api,
  workspaceId: string,
  filter: SimulationRunSummaryQuery,
  signal: AbortSignal,
) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(filter)) {
    if (value !== undefined) query.set(key, value);
  }
  return api(
    `${basePath(workspaceId)}/summary?${query.toString()}`,
    simulationRunSummaryResponseSchema,
    { signal },
  );
}

// Runs every visible scenario of the selected workflows, or the selected
// scenarios, now, on each agent model it runs on. The same key replays the
// same batch, so a retry after a lost answer starts nothing twice.
export const runScenariosBulk = (
  api: Api,
  workspaceId: string,
  input: SimulationBulkRunRequest,
  idempotencyKey: string,
) =>
  api(`${basePath(workspaceId)}/runs/bulk`, simulationBulkRunResponseSchema, {
    method: 'POST',
    body: simulationBulkRunRequestSchema.parse(input),
    idempotencyKey,
  });
