import type {
  SimulationRunHeader,
  SimulationJourneyResponse,
  SimulationRunResults,
  simulationAttemptListResponseSchema,
  simulationLogsResponseSchema,
  simulationExecutionPageQuerySchema,
  simulationExecutionPageSchema,
  SimulationRunSummaryCounts,
  SimulationRunSummaryQuery,
  SimulationRunSummaryResponse,
  simulationRunAgentModelListResponseSchema,
} from '@agentrail/contracts';
import type { z } from 'zod';
import {
  agentModels,
  ask,
  domain,
  hoursAgo,
  ids,
  pageOf,
  sampleId,
  scopeFailure,
  utcDay,
} from './company.js';

type Executions = z.infer<typeof simulationExecutionPageSchema>;
type Run = Extract<Executions['items'][number], { state: 'ended' }>;

function executionRows(now: Date): Run[] {
  return Array.from({ length: 28 }, (_, index): Run => {
    const model = index % 2 === 0 ? agentModels[0] : agentModels[1];
    return {
      runId: index === 0 ? ids.run : sampleId(200 + index),
      promptText: ask,
      agent: model.agent,
      model: model.model,
      provider: index % 2 === 0 ? 'anthropic' : 'openai',
      repository: {
        url: `https://git.${domain}/kestrel/connect`,
        revision: 'main',
        commit: 'b'.repeat(40),
      },
      usage: {
        tokensIn: '4821',
        tokensOut: '940',
        cacheReadTokens: '0',
        cacheWriteTokens: '0',
        providerCalls: 7,
        cost: '0.047',
      },
      createdAt: hoursAgo(now, 1 + index * 4),
      testSide: null,
      judgingStatus: 'judged',
      runValidity: 'valid',
      askType: 'job',
      conclusion:
        index === 0
          ? {
              kind: 'didnt_get_there',
              label: 'Job not completed',
              tone: 'negative',
            }
          : {
              kind: 'done_expected_route',
              label: 'Job completed',
              tone: 'positive',
            },
      state: 'ended',
      status: index === 0 ? 'failed' : 'finished',
      startedAt: hoursAgo(now, 0.99 + index * 4),
      endedAt: hoursAgo(now, 0.96 + index * 4),
    };
  });
}

export function executions(
  now: Date,
  query: z.infer<typeof simulationExecutionPageQuerySchema>,
): Executions {
  return pageOf(
    executionRows(now).filter(
      (run) =>
        query.recording === undefined &&
        (!query.status || run.status === query.status) &&
        (!query.askType || run.askType === query.askType) &&
        (!query.judgingStatus || run.judgingStatus === query.judgingStatus),
    ),
    query.page,
    query.pageSize,
  );
}

function counts(rows: Run[]): SimulationRunSummaryCounts {
  const runs = rows.length;
  return {
    runs,
    statuses: {
      waiting: 0,
      running: 0,
      finished: rows.filter((row) => row.status === 'finished').length,
      failed: rows.filter((row) => row.status === 'failed').length,
      timed_out: 0,
      couldnt_start: 0,
      interrupted: 0,
      cancelled: 0,
    },
    spend: {
      usd: (runs * 0.047).toFixed(3),
      pricedRuns: runs,
      unpricedRuns: 0,
      tokensIn: String(runs * 4821),
      tokensOut: String(runs * 940),
      cacheReadTokens: '0',
      cacheWriteTokens: '0',
    },
  };
}

export function executionSummary(
  now: Date,
  query: SimulationRunSummaryQuery,
): SimulationRunSummaryResponse {
  const from = query.from === undefined ? -Infinity : Date.parse(query.from);
  const to = query.to === undefined ? Infinity : Date.parse(query.to);
  const rows = executionRows(now).filter(({ createdAt }) => {
    const instant = Date.parse(createdAt);
    return instant >= from && instant < to;
  });
  const total = counts(rows);
  if (query.groupBy)
    return {
      ...total,
      groups: agentModels.map(({ id, agent, model }) => ({
        key: query.groupBy === 'agent' ? agent : id,
        label: query.groupBy === 'agent' ? agent : `${agent} · ${model}`,
        ...counts(rows.filter((row) => row.agent === agent)),
      })),
    };
  if (query.interval === 'day')
    return {
      ...total,
      periods: Array.from({ length: 7 }, (_, index) => {
        const day = utcDay(now, 6 - index);
        return {
          period: `${day}T00:00:00.000Z`,
          ...counts(rows.filter((row) => row.createdAt.startsWith(day))),
        };
      }),
    };
  return total;
}

export function executionAgentModels(): z.infer<
  typeof simulationRunAgentModelListResponseSchema
> {
  return { items: agentModels };
}

function runOf(now: Date, id: string) {
  return executionRows(now).find((run) => run.runId === id);
}

export function runHeader(
  now: Date,
  id: string,
): SimulationRunHeader | undefined {
  const run = runOf(now, id);
  if (!run) return undefined;
  return {
    runId: run.runId,
    agentModelId: (run.provider === 'anthropic'
      ? agentModels[0]
      : agentModels[1]
    ).id,
    scenarioId: ids.scenario,
    promptText: run.promptText,
    agent: run.agent,
    agentImageDigest: 'sha256:' + 'a'.repeat(64),
    agentReportedVersion: null,
    provider: run.provider,
    model: run.model,
    repository: run.repository,
    timeBudgetSeconds: 300,
    testSide: null,
    execution: {
      state: 'ended',
      ending: run.status === 'failed' ? 'agent_failed' : 'finished',
      cause: run.status === 'failed' ? scopeFailure : null,
      endedAt: run.endedAt,
      startedAt: run.startedAt,
      attempt: 1,
      stages: [],
    },
    evidence: { complete: true, note: null, files: [] },
    evaluation: {
      state: 'not_available',
      reason: 'See the Results tab for the recorded outcome.',
    },
    usage: run.usage,
    createdAt: run.createdAt,
  };
}

export function runAttempts(
  now: Date,
  id: string,
): z.infer<typeof simulationAttemptListResponseSchema> | undefined {
  const run = runHeader(now, id);
  if (!run?.execution.startedAt) return undefined;
  return {
    attempts: [
      {
        attempt: 1,
        startedAt: run.execution.startedAt,
        endedAt: run.execution.endedAt,
        ending: run.execution.ending,
        cause: run.execution.cause,
        repositoryCommit: run.repository?.commit ?? null,
        usage: run.usage,
        evidence: { complete: true, note: null },
        stages: [],
      },
    ],
  };
}

const recordedSteps = [
  {
    seq: 1,
    startSeconds: 0,
    input: 'GET /docs/github',
    surface: 'docs',
    failed: false,
  },
  {
    seq: 7,
    startSeconds: 23,
    input: 'GET /integrations/github',
    surface: 'website',
    failed: false,
  },
  {
    seq: 12,
    startSeconds: 65,
    input: 'POST /repositories/connect',
    surface: 'api',
    failed: true,
  },
] as const;

export function runJourney(
  now: Date,
  id: string,
): SimulationJourneyResponse | undefined {
  if (!runOf(now, id)) return undefined;
  return {
    attempt: 1,
    steps: recordedSteps.length,
    seconds: 72,
    stages: [
      {
        stage: 'build',
        state: 'reached',
        seconds: 72,
        entries: [
          {
            after: null,
            startSeconds: 0,
            seconds: 72,
            steps: recordedSteps.map((step) => ({
              ...step,
              lastSeq: step.seq,
              action: 'web_fetch',
              count: 1,
              tool: null,
              subject: null,
              files: [],
              check: null,
              web: null,
              network: [],
            })),
          },
        ],
      },
    ],
    networkRecorded: null,
    damagedLines: [],
    browser: null,
  };
}

export function runLogs(
  now: Date,
  id: string,
): z.infer<typeof simulationLogsResponseSchema> | undefined {
  if (!runOf(now, id)) return undefined;
  return {
    rows: recordedSteps.map((step) => ({
      seq: step.seq,
      at: new Date(
        now.getTime() - 3600000 + step.startSeconds * 1000,
      ).toISOString(),
      kind: 'web',
      content: [
        {
          type: 'message',
          text: `${step.input} — ${step.failed ? '403 Forbidden' : '200 OK'}`,
        },
      ],
    })),
    counts: {
      kinds: [{ kind: 'web', count: recordedSteps.length, inFocus: true }],
      focus: recordedSteps.length,
      all: recordedSteps.length,
    },
    total: recordedSteps.length,
    nextSeq: null,
    damagedLines: [],
  };
}

export function runResults(
  now: Date,
  id: string,
): SimulationRunResults | undefined {
  const run = runOf(now, id);
  if (!run) return undefined;
  return {
    attempt: 1,
    recordComplete: true,
    judgingStatus: 'judged',
    runValidity: 'valid',
    askType: 'job',
    recordObservability: 'complete',
    conclusion: run.conclusion,
    consistencyFlags: [],
    state: 'judged',
    cause: null,
    sections: [
      {
        kind: 'claimed_outcome',
        label: 'Job outcome',
        state: 'judged',
        cause: null,
        items: [
          {
            subject: 'Connect a private GitHub repository',
            value: run.status === 'failed' ? 'Did not finish' : 'Finished',
            seq: run.status === 'failed' ? 12 : null,
            evidence: run.status === 'failed' ? scopeFailure : null,
          },
        ],
      },
    ],
  };
}

export function runDiff(now: Date, id: string) {
  return runOf(now, id) ? { files: [] } : undefined;
}

export function runNetwork(now: Date, id: string) {
  return runOf(now, id)
    ? {
        rows: [],
        total: 0,
        nextSeq: null,
        recorded: 'No network capture was stored.',
        damagedLines: [],
      }
    : undefined;
}

export function executionRepositories(now: Date) {
  return {
    items: [
      ...new Set(
        executionRows(now).flatMap((run) =>
          run.repository ? [run.repository.url] : [],
        ),
      ),
    ],
  };
}
