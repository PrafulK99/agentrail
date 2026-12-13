import type {
  SimulationAskType,
  SimulationJudgingStatus,
  SimulationRunStatus,
  SimulationRunSummaryQuery,
} from '@agentrail/contracts';
import type { WorkspaceKeyScope } from '../workspace-scope';

export interface ExecutionFilters {
  agentModelId?: string;
  // A repository URL, or `none` for an empty project.
  repository?: string;
  status?: SimulationRunStatus;
  askType?: SimulationAskType;
  judgingStatus?: SimulationJudgingStatus;
}

/** The date window the list asks for. `to` is exclusive. Absent is every run. */
export interface ExecutionWindow {
  readonly from?: string;
  readonly to?: string;
}

export const simulationKeys = {
  // The catalogue is the same in every workspace, and still belongs to the
  // signed-in user and organization it was read under.
  starterRepositories: ({ userId, orgId }: WorkspaceKeyScope) =>
    ['simulation-starter-repositories', userId, orgId] as const,
  all: ({ userId, orgId, workspaceId }: WorkspaceKeyScope) =>
    ['simulations', userId, orgId, workspaceId] as const,
  // How the workspace's prompts run on the schedule.
  settings: (scope: WorkspaceKeyScope) =>
    [...simulationKeys.all(scope), 'settings'] as const,
  // What lists the workspace's runs: every page of executions, whatever its
  // filters, and the options those filters offer. A launch changes these and
  // nothing already read about a run.
  lists: (scope: WorkspaceKeyScope) =>
    [...simulationKeys.all(scope), 'lists'] as const,
  // Every runs summary read, whatever its filters.
  summaries: (scope: WorkspaceKeyScope) =>
    [...simulationKeys.lists(scope), 'summary'] as const,
  summary: (scope: WorkspaceKeyScope, filter: SimulationRunSummaryQuery) =>
    [...simulationKeys.summaries(scope), filter] as const,
  // One numbered page of the Executions table.
  executions: (
    scope: WorkspaceKeyScope,
    input: {
      filters: ExecutionFilters;
      search: string;
      page: number;
      pageSize: number;
      window?: ExecutionWindow;
      recording?: 'browser';
    },
  ) =>
    [
      ...simulationKeys.lists(scope),
      'executions',
      input.recording ?? null,
      input.filters.agentModelId ?? null,
      input.filters.repository ?? null,
      input.filters.status ?? null,
      input.filters.askType ?? null,
      input.filters.judgingStatus ?? null,
      input.search,
      input.window?.from ?? null,
      input.window?.to ?? null,
      input.page,
      input.pageSize,
    ] as const,
  // How many runs are running and how many waiting.
  repositories: (scope: WorkspaceKeyScope) =>
    [...simulationKeys.lists(scope), 'repositories'] as const,
  executionAgentModels: (scope: WorkspaceKeyScope) =>
    [...simulationKeys.lists(scope), 'execution-agent-models'] as const,
  // Everything read about one run; `attempt` is null for its current one.
  run: (scope: WorkspaceKeyScope, runId: string) =>
    [...simulationKeys.all(scope), 'run', runId] as const,
  attempts: (scope: WorkspaceKeyScope, runId: string) =>
    [...simulationKeys.run(scope, runId), 'attempts'] as const,
  // The log so far of the attempt that is running.
  live: (scope: WorkspaceKeyScope, runId: string) =>
    [...simulationKeys.run(scope, runId), 'live'] as const,
  record: (
    scope: WorkspaceKeyScope,
    runId: string,
    part: 'logs' | 'diff' | 'network' | 'journey' | 'results',
    attempt: number | undefined,
    kinds?: readonly string[],
  ) =>
    [
      ...simulationKeys.run(scope, runId),
      part,
      attempt ?? null,
      kinds?.join(',') ?? null,
    ] as const,
  diffFile: (
    scope: WorkspaceKeyScope,
    runId: string,
    attempt: number | undefined,
    path: string,
  ) =>
    [
      ...simulationKeys.run(scope, runId),
      'diff-file',
      attempt ?? null,
      path,
    ] as const,
  // When one log line was written: the line a journey's first step is on
  // anchors the journey's clock to the network record's times.
  lineTime: (
    scope: WorkspaceKeyScope,
    runId: string,
    attempt: number,
    seq: number,
  ) =>
    [...simulationKeys.run(scope, runId), 'line-time', attempt, seq] as const,
  browserFile: (
    scope: WorkspaceKeyScope,
    runId: string,
    attempt: number | undefined,
    path: string,
  ) =>
    [
      ...simulationKeys.run(scope, runId),
      'browser-file',
      attempt ?? null,
      path,
    ] as const,
  sessionFile: (
    scope: WorkspaceKeyScope,
    runId: string,
    attempt: number | undefined,
    path: string,
  ) =>
    [
      ...simulationKeys.run(scope, runId),
      'session-file',
      attempt ?? null,
      path,
    ] as const,
};
