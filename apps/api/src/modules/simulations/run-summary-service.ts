import type {
  SimulationRunSummaryCounts,
  SimulationRunSummaryQuery,
  SimulationRunSummaryResponse,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import {
  accessContextService,
  type OrganizationAccessContext,
} from '../../access/access-context-service.js';
import { timelineOf } from '../../domain/period-timeline.js';
import { InvariantViolationError } from '../../errors/index.js';
import {
  summarizeRuns,
  type RunSummaryRow,
  type RunSummarySplit,
} from './run-repository.js';

/**
 * The runs summary: a workspace's
 * simulation runs created in a window, counted by status in the run list's
 * words, with what every attempt of them spent. Computed in one statement
 * when asked; counts never come from paging the run list.
 */

export interface SimulationRunSummaryService {
  summarize(
    context: OrganizationAccessContext,
    workspaceId: string,
    query: SimulationRunSummaryQuery,
  ): Promise<SimulationRunSummaryResponse>;
}

function splitOf(
  query: SimulationRunSummaryQuery,
): RunSummarySplit | undefined {
  if (query.groupBy !== undefined) return { by: query.groupBy };
  if (query.interval !== undefined)
    return { by: 'period', interval: query.interval };
  return undefined;
}

function countsOf(row: RunSummaryRow): SimulationRunSummaryCounts {
  return {
    runs: row.runs,
    statuses: {
      waiting: row.queued,
      running: row.running,
      finished: row.finished,
      failed: row.agent_failed,
      timed_out: row.time_limit_reached,
      couldnt_start: row.could_not_start,
      interrupted: row.interrupted,
      cancelled: row.cancelled,
    },
    spend: {
      usd: row.usd,
      pricedRuns: row.priced_runs,
      unpricedRuns: row.unpriced_runs,
      tokensIn: row.tokens_in,
      tokensOut: row.tokens_out,
      cacheReadTokens: row.cache_read_tokens,
      cacheWriteTokens: row.cache_write_tokens,
    },
  };
}

/** A period with no runs: zero runs is a count, not a missing value. */
const NO_RUNS: SimulationRunSummaryCounts = {
  runs: 0,
  statuses: {
    waiting: 0,
    running: 0,
    finished: 0,
    failed: 0,
    timed_out: 0,
    couldnt_start: 0,
    interrupted: 0,
    cancelled: 0,
  },
  spend: {
    usd: '0',
    pricedRuns: 0,
    unpricedRuns: 0,
    tokensIn: '0',
    tokensOut: '0',
    cacheReadTokens: '0',
    cacheWriteTokens: '0',
  },
};

export function createSimulationRunSummaryService(deps: {
  readonly database: DatabaseRuntime['db'];
}): SimulationRunSummaryService {
  return {
    async summarize(context, workspaceId, query) {
      const workspace = await accessContextService.requireWorkspace(
        deps.database,
        context,
        workspaceId,
      );
      const from = query.from === undefined ? undefined : new Date(query.from);
      const to = query.to === undefined ? undefined : new Date(query.to);
      const split = splitOf(query);
      const rows = await summarizeRuns(deps.database, {
        orgId: workspace.orgId,
        workspaceId: workspace.workspaceId,
        from,
        to,
        agentModelId: query.agentModelId,
        topicId: query.topicId,
        tagId: query.tagId,
        repository: query.repository,
        q: query.q,
        split,
      });
      const whole = rows.find((row) => row.whole);
      // An aggregate over the empty grouping set always returns its row.
      if (!whole)
        throw new InvariantViolationError('The runs summary has no whole row');
      const parts = rows.filter((row) => !row.whole);
      if (split === undefined) return countsOf(whole);
      if (split.by !== 'period')
        return {
          ...countsOf(whole),
          groups: parts.map((row) => {
            if (row.key === null || row.label === null)
              throw new InvariantViolationError(
                'A runs summary group has no key',
              );
            return { key: row.key, label: row.label, ...countsOf(row) };
          }),
        };
      const byPeriod = new Map(
        parts.flatMap((row) =>
          row.period === null ? [] : [[row.period.getTime(), row] as const],
        ),
      );
      return {
        ...countsOf(whole),
        periods: timelineOf(
          { interval: split.interval, from, to },
          [...byPeriod.keys()].map((time) => new Date(time)),
        ).map((period) => {
          const row = byPeriod.get(period.getTime());
          return {
            period: period.toISOString(),
            ...(row === undefined ? NO_RUNS : countsOf(row)),
          };
        }),
      };
    },
  };
}
