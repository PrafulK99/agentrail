import type {
  JourneyAlertPeriod,
  JourneyAlertStopReadQuery,
  JourneyAlertStopReadResponse,
  JourneyAlertsReadQuery,
  JourneyAlertsTableResponse,
  JourneyAlertReplay,
  journeyAlertsResponseSchema,
} from '@agentrail/contracts';
import type { z } from 'zod';
import {
  jobAlertRow,
  outsideAlertRow,
  tableFacets,
} from '../../journey-alerts/table-view.js';
import {
  daysAgo,
  domain,
  ids,
  hoursAgo,
  sampleId,
  scopeFailure,
  utcDay,
  workflowTitle,
} from './company.js';

type Alerts = z.infer<typeof journeyAlertsResponseSchema>;

const outsideStopId = sampleId(161);
const jobStatus = { number: 1, state: 'open', muted: false } as const;
const outsideStatus = { number: 2, state: 'open', muted: false } as const;

const SAMPLE_SERIES: Record<
  JourneyAlertPeriod,
  {
    readonly dailyStops: readonly number[];
    readonly finished: number;
    readonly previous: {
      readonly counted: number;
      readonly finished: number;
      readonly stopped: number;
    };
    readonly outsideDaily: readonly number[];
    readonly outsidePrevious: number;
    readonly probes: number;
  }
> = {
  '24h': {
    dailyStops: [4],
    finished: 14,
    previous: { counted: 16, finished: 13, stopped: 3 },
    outsideDaily: [2],
    outsidePrevious: 1,
    probes: 3,
  },
  '7d': {
    dailyStops: [4, 6, 3, 8, 4, 1, 2],
    finished: 65,
    previous: { counted: 81, finished: 66, stopped: 15 },
    outsideDaily: [2, 1, 0, 1, 1, 0, 0],
    outsidePrevious: 2,
    probes: 12,
  },
  '30d': {
    dailyStops: [
      4, 6, 3, 8, 4, 1, 2, 3, 5, 2, 4, 1, 0, 3, 2, 4, 6, 2, 1, 3, 2, 1, 0, 2, 3,
      1, 2, 1, 0, 1,
    ],
    finished: 248,
    previous: { counted: 295, finished: 237, stopped: 58 },
    outsideDaily: [
      2, 1, 0, 1, 1, 0, 0, 1, 2, 0, 1, 0, 1, 0, 2, 1, 0, 1, 0, 1, 0, 0, 1, 0, 1,
      0, 0, 1, 0, 0,
    ],
    outsidePrevious: 11,
    probes: 41,
  },
};

export function alerts(now: Date, period: JourneyAlertPeriod): Alerts {
  const sample = SAMPLE_SERIES[period];
  const stopped = sample.dailyStops.reduce((sum, count) => sum + count, 0);
  const outsideStopped = sample.outsideDaily.reduce(
    (sum, count) => sum + count,
    0,
  );
  const agent = { name: 'Claude Code', model: 'Claude Sonnet 4.6' };
  const stepKey = 'grant_repository_access';
  const replay: JourneyAlertReplay = {
    state: 'explained',
    reason: null,
    explanation: {
      runIds: [ids.run],
      stopped: [
        {
          runId: ids.run,
          stepKey,
          stepTitle: 'Grant repository access',
          failureKind: 'product_api_error',
          quote: scopeFailure,
        },
      ],
    },
  };
  return {
    period,
    probes: sample.probes,
    newStops: 1,
    hasAnyStops: true,
    settlementWindowMinutes: 30,
    jobs: [
      {
        workflowId: ids.workflow,
        title: workflowTitle,
        counted: stopped + sample.finished,
        finished: sample.finished,
        stopped,
        waitingOnSignIn: 0,
        previous: {
          ...sample.previous,
          waitingOnSignIn: 0,
        },
        proven: stopped + sample.finished,
        inferred: 0,
        agents: [
          {
            ...agent,
            counted: stopped + sample.finished,
            finished: sample.finished,
            stopped,
            waitingOnSignIn: 0,
          },
        ],
        steps: [
          {
            key: stepKey,
            title: 'Grant repository access',
            inJob: true,
            lines: [
              {
                kind: 'refused',
                stopped,
                previousStopped: sample.previous.stopped,
                answers: [{ answer: '403', count: stopped }],
                agents: [{ ...agent, count: stopped }],
                proven: stopped,
                inferred: 0,
                stopId: ids.stop,
                firstSeenAt: daysAgo(now, 6),
                replay,
              },
            ],
          },
        ],
        perDay: sample.dailyStops.flatMap((count, index) =>
          count === 0
            ? []
            : [
                {
                  day: utcDay(now, index),
                  stepKey,
                  kind: 'refused' as const,
                  stopped: count,
                },
              ],
        ),
      },
    ],
    outside: [
      {
        stopId: outsideStopId,
        surface: 'api',
        host: `api.${domain}`,
        answer: '404',
        stopped: outsideStopped,
        previousStopped: sample.outsidePrevious,
        agents: [{ ...agent, count: outsideStopped }],
        proven: outsideStopped,
        inferred: 0,
        perDay: sample.outsideDaily.flatMap((count, index) =>
          count === 0 ? [] : [{ day: utcDay(now, index), stopped: count }],
        ),
        firstSeenAt: daysAgo(now, 2),
        replay: { state: 'not_possible', reason: 'no_job', explanation: null },
      },
    ],
  };
}

export function alertsRead(
  now: Date,
  query: JourneyAlertsReadQuery,
): Alerts | JourneyAlertsTableResponse {
  const sample = alerts(now, query.period);
  if (query.view !== 'table') return sample;
  const rows = [
    ...sample.jobs.flatMap((job) =>
      job.steps.flatMap((step) =>
        step.lines.map((line) => jobAlertRow(jobStatus, job.title, step, line)),
      ),
    ),
    ...sample.outside.map((stop) => outsideAlertRow(outsideStatus, stop)),
  ];
  return { ...sample, ...tableFacets(rows, query) };
}

export function alertStop(
  now: Date,
  query: JourneyAlertStopReadQuery,
  id: string,
): JourneyAlertStopReadResponse | undefined {
  const { jobs, outside } = alerts(now, query.period);
  const step = jobs
    .flatMap((job) => job.steps)
    .find((item) => item.lines.some((line) => line.stopId === id));
  const line = step?.lines.find((item) => item.stopId === id);
  const group = outside.find((item) => item.stopId === id);
  const stop = line ?? group;
  if (!stop) return undefined;

  const endedAt = hoursAgo(now, 1);
  return {
    stopId: id,
    ...(query.view === 'table' ? (line ? jobStatus : outsideStatus) : {}),
    kind: line ? 'job' : 'outside',
    line: line?.kind ?? null,
    stepKey: step?.key ?? null,
    stepTitle: step?.title ?? null,
    surface: group?.surface ?? null,
    host: group?.host ?? null,
    answer: group?.answer ?? null,
    outsideBreakdown: group
      ? {
          primaryCategory: 'discovery_file_missing',
          summary: `Agents probed ${group.host} for standard agent, MCP, or OAuth discovery files that are not published yet.`,
          sampledJourneys: group.stopped,
          topRequests: [
            {
              request: 'GET /.well-known/mcp/server-card.json',
              count: Math.max(1, Math.ceil(group.stopped * 0.6)),
              category: 'discovery_file_missing',
              explanation:
                'Agent probed for an MCP server discovery card (`/.well-known/mcp…`) that this host does not publish.',
            },
            {
              request: 'GET /llms.txt',
              count: Math.max(
                1,
                group.stopped - Math.ceil(group.stopped * 0.6),
              ),
              category: 'discovery_file_missing',
              explanation:
                'Agent requested `/llms.txt` to read machine-readable site instructions, which this host does not publish.',
            },
          ],
        }
      : null,
    firstSeenAt: stop.firstSeenAt,
    stopped: stop.stopped,
    agents: stop.agents,
    finishedAgents: line ? [] : null,
    proven: stop.proven,
    inferred: stop.inferred,
    replay: stop.replay,
    recentJourney: {
      journeyId: ids.journey,
      agent: stop.agents[0]?.name ?? null,
      endedAt,
      steps: [
        {
          at: endedAt,
          surface: 'api',
          method: 'POST',
          host: `api.${domain}`,
          path: '/repositories/connect',
          status: line ? 403 : 404,
          tool: null,
          failed: true,
          jobStepTitle: step?.title ?? null,
        },
      ],
    },
  };
}
