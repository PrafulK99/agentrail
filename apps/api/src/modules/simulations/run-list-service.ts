import {
  simulationJudgingConclusionSchema,
  simulationRecordingSummarySchema,
} from '@agentrail/contracts';
import type {
  SimulationAskType,
  SimulationExecution,
  SimulationExecutionListQuery,
  SimulationExecutionListResponse,
  SimulationExecutionPage,
  SimulationExecutionPageQuery,
  SimulationJudgingStatus,
  SimulationRunRepositoryListResponse,
  SimulationRunAgentModelListResponse,
  SimulationRunStatus,
  SimulationUsage,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import {
  accessContextService,
  type OrganizationAccessContext,
} from '../../access/access-context-service.js';
import {
  decodeTimestampIdCursor,
  encodeTimestampIdCursor,
} from '../../domain/keyset-cursor.js';
import { readNumberedPage } from '../../domain/page-number.js';
import {
  countRuns,
  listRunAgentModels,
  listRunRepositories,
  listRunsByPage,
  listRunsPage,
  type ListedRunFilters,
} from './run-repository.js';
import { askTypeOf, runValidityOf } from '../simulation-judging/validity.js';
import { endedRunStatus, runStatusColumns } from './run-status.js';
import {
  modelUsageByExecution,
  usageByExecution,
  usageOf,
} from './usage-reading.js';
import {
  listUsageByModelForExecutions,
  sumUsageByExecution,
} from './usage-repository.js';

/**
 * Listing a workspace's executions: every run but gate runs, whatever its
 * ending, newest first by when it was launched, each with its status in the
 * words a person reads, and narrowed to one status or a date window on
 * request.
 *
 * What a row shows is what the run froze -- its prompt text, agent, model and
 * repository -- so renaming a catalogue row or editing the prompt later
 * changes nothing here.
 */

const CURSOR_NAMESPACE = 'simulation_runs';

export interface SimulationRunListService {
  list(
    context: OrganizationAccessContext,
    workspaceId: string,
    query: SimulationExecutionListQuery,
  ): Promise<SimulationExecutionListResponse>;
  /** One numbered page of the Executions table and the filters' total. */
  page(
    context: OrganizationAccessContext,
    workspaceId: string,
    query: SimulationExecutionPageQuery,
  ): Promise<SimulationExecutionPage>;
  repositories(
    context: OrganizationAccessContext,
    workspaceId: string,
  ): Promise<SimulationRunRepositoryListResponse>;
  agentModels(
    context: OrganizationAccessContext,
    workspaceId: string,
  ): Promise<SimulationRunAgentModelListResponse>;
}

type ListedRunRow = Awaited<ReturnType<typeof listRunsPage>>[number];

function listFilters(query: {
  readonly recording?: 'browser' | undefined;
  readonly agentModelId?: string | undefined;
  readonly repository?: string | undefined;
  readonly status?: SimulationRunStatus | undefined;
  readonly askType?: SimulationAskType | undefined;
  readonly judgingStatus?: SimulationJudgingStatus | undefined;
  readonly q?: string | undefined;
  readonly from?: string | undefined;
  readonly to?: string | undefined;
}): ListedRunFilters {
  return {
    ...(query.recording === undefined ? {} : { recording: query.recording }),
    ...(query.agentModelId === undefined
      ? {}
      : { agentModelId: query.agentModelId }),
    ...(query.repository === undefined ? {} : { repository: query.repository }),
    ...(query.status === undefined
      ? {}
      : { status: runStatusColumns(query.status) }),
    ...(query.askType === undefined ? {} : { askType: query.askType }),
    ...(query.judgingStatus === undefined
      ? {}
      : { judgingStatus: query.judgingStatus }),
    ...(query.q === undefined ? {} : { q: query.q }),
    ...(query.from === undefined ? {} : { from: new Date(query.from) }),
    ...(query.to === undefined ? {} : { to: new Date(query.to) }),
  };
}

function historicalExclusion(row: ListedRunRow) {
  if (row.state !== 'ended' || row.run_validity !== null) return null;
  // Billing cleanup publishes its own pass. Only the ordinary live skip
  // rules can be inferred for runs without one.
  const validity = runValidityOf({ ...row, ended_by_provider_credit: false });
  return validity === 'valid' ? null : validity;
}

function listedExecution(
  row: ListedRunRow,
  usage: SimulationUsage,
): SimulationExecution {
  const fallbackValidity = historicalExclusion(row);
  const listed = {
    judgingStatus:
      row.judging_status ??
      (fallbackValidity !== null
        ? 'skipped'
        : row.state === 'ended'
          ? 'queued'
          : null),
    runValidity: row.run_validity ?? fallbackValidity,
    askType:
      row.ask_type ??
      askTypeOf({
        is_job_ask: row.is_job_ask,
        scenario_kind: row.scenario_kind,
      }),
    conclusion: simulationJudgingConclusionSchema
      .nullable()
      .parse(row.conclusion),
    ...(row.recording === undefined
      ? {}
      : {
          recording: row.recording,
          recordingSummary: simulationRecordingSummarySchema
            .nullable()
            .parse(row.recording_summary),
        }),
    runId: row.id,
    promptText: row.prompt_text,
    agent: row.agent_name,
    model: row.model,
    provider: row.provider,
    repository:
      row.repository_url === null || row.repository_revision === null
        ? null
        : {
            url: row.repository_url,
            revision: row.repository_revision,
            commit: row.repository_commit,
          },
    usage,
    createdAt: row.created_at.toISOString(),
    testSide: row.test_side,
  };
  switch (row.state) {
    case 'queued':
      return { ...listed, state: 'queued', status: 'waiting' };
    case 'running':
      return {
        ...listed,
        state: 'running',
        status: 'running',
        startedAt: row.started_at.toISOString(),
      };
    case 'ended':
      return {
        ...listed,
        state: 'ended',
        status: endedRunStatus(row.ending),
        startedAt: row.started_at?.toISOString() ?? null,
        endedAt: row.ended_at.toISOString(),
      };
  }
}

export function createSimulationRunListService(deps: {
  readonly database: DatabaseRuntime['db'];
}): SimulationRunListService {
  // Each row's current attempt, as its header counts it: one query for the
  // page, never one per row.
  async function withUsage(
    scope: { readonly orgId: string; readonly workspaceId: string },
    rows: readonly ListedRunRow[],
  ) {
    const executionIds = rows.flatMap((row) =>
      row.current_execution_id === null ? [] : [row.current_execution_id],
    );
    const [sumRows, modelRows] = await Promise.all([
      sumUsageByExecution(deps.database, { ...scope, executionIds }),
      listUsageByModelForExecutions(deps.database, { ...scope, executionIds }),
    ]);
    const usage = usageByExecution(sumRows);
    const byModel = modelUsageByExecution(modelRows);
    return rows.map((row) =>
      listedExecution(
        row,
        usageOf(
          row.current_execution_id === null
            ? undefined
            : usage.get(row.current_execution_id),
          row.current_execution_id === null
            ? undefined
            : byModel.get(row.current_execution_id),
        ),
      ),
    );
  }

  return {
    async list(context, workspaceId, query) {
      const workspace = await accessContextService.requireWorkspace(
        deps.database,
        context,
        workspaceId,
      );
      const cursor = decodeTimestampIdCursor(CURSOR_NAMESPACE, query.cursor);
      const rows = await listRunsPage(deps.database, {
        orgId: workspace.orgId,
        workspaceId: workspace.workspaceId,
        filters: listFilters(query),
        ...(cursor ? { cursor } : {}),
        limit: query.limit + 1,
      });
      const hasMore = rows.length > query.limit;
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);
      return {
        items: await withUsage(workspace, page),
        nextCursor:
          hasMore && last
            ? encodeTimestampIdCursor(CURSOR_NAMESPACE, {
                createdAt: last.created_at,
                id: last.id,
              })
            : null,
      };
    },

    async page(context, workspaceId, query) {
      const workspace = await accessContextService.requireWorkspace(
        deps.database,
        context,
        workspaceId,
      );
      const scope = {
        orgId: workspace.orgId,
        workspaceId: workspace.workspaceId,
        filters: listFilters(query),
      };
      const page = await readNumberedPage(deps.database, query, {
        rows: (executor, window) =>
          listRunsByPage(executor, { ...scope, ...window }),
        total: (executor) => countRuns(executor, scope),
      });
      return {
        items: await withUsage(workspace, page.rows),
        total: page.total,
        page: page.page,
        pageSize: page.pageSize,
      };
    },

    async repositories(context, workspaceId) {
      const workspace = await accessContextService.requireWorkspace(
        deps.database,
        context,
        workspaceId,
      );
      const rows = await listRunRepositories(deps.database, {
        orgId: workspace.orgId,
        workspaceId: workspace.workspaceId,
      });
      return { items: rows.map((row) => row.repository_url) };
    },

    async agentModels(context, workspaceId) {
      const workspace = await accessContextService.requireWorkspace(
        deps.database,
        context,
        workspaceId,
      );
      const rows = await listRunAgentModels(deps.database, {
        orgId: workspace.orgId,
        workspaceId: workspace.workspaceId,
      });
      return {
        items: rows.map((row) => ({
          id: row.agent_model_id,
          agent: row.agent_name,
          model: row.model,
        })),
      };
    },
  };
}
