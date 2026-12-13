import type {
  JourneyAlertAgent,
  JourneyAlertJob,
  JourneyAlertLine,
  JourneyAlertLineKind,
  JourneyAlertOutsideStop,
  JourneyAlertPeriod,
  JourneyAlertsResponse,
} from '@agentrail/contracts';

/**
 * What the page shows: a job, with the line whose stop is open if any, or a
 * group outside known jobs. Links from Slack and email name a job
 * (`?job=<workflowId>`) or a stop (`?stop=<stopId>`); otherwise the job with
 * the most stopped agents, or the first outside group when there is no job.
 */
export type AlertSelection =
  | { kind: 'job'; job: JourneyAlertJob; stopId: string | undefined }
  | { kind: 'outside'; stop: JourneyAlertOutsideStop };

export function selectAlert(
  alerts: Pick<JourneyAlertsResponse, 'jobs' | 'outside'>,
  wanted: { job: string | null; stop: string | null },
): AlertSelection | undefined {
  if (wanted.stop !== null) {
    const outside = alerts.outside.find((stop) => stop.stopId === wanted.stop);
    if (outside) return { kind: 'outside', stop: outside };
    const job = alerts.jobs.find((each) =>
      each.steps.some((step) =>
        step.lines.some((line) => line.stopId === wanted.stop),
      ),
    );
    if (job) return { kind: 'job', job, stopId: wanted.stop };
  }
  if (wanted.job !== null) {
    const job = alerts.jobs.find((each) => each.workflowId === wanted.job);
    if (job) return { kind: 'job', job, stopId: undefined };
  }
  const [first] = alerts.jobs;
  if (first) return { kind: 'job', job: first, stopId: undefined };
  const [outside] = alerts.outside;
  return outside ? { kind: 'outside', stop: outside } : undefined;
}

/** Where a stop sits in the period's read: its job's line, or its outside group. */
export type StopPlace =
  | {
      kind: 'job';
      job: JourneyAlertJob;
      stepTitle: string;
      line: JourneyAlertLine;
    }
  | { kind: 'outside'; stop: JourneyAlertOutsideStop };

export function placeOf(
  alerts: Pick<JourneyAlertsResponse, 'jobs' | 'outside'>,
  stopId: string,
): StopPlace | undefined {
  const outside = alerts.outside.find((stop) => stop.stopId === stopId);
  if (outside) return { kind: 'outside', stop: outside };
  for (const job of alerts.jobs)
    for (const step of job.steps)
      for (const line of step.lines)
        if (line.stopId === stopId)
          return { kind: 'job', job, stepTitle: step.title ?? step.key, line };
  return undefined;
}

/**
 * The alert the sheet opens. `?stop=` names it. A Slack link naming only a
 * job (`?job=<workflowId>`) opens that job's alert with the most stopped
 * agents, a sign-in wait only when the job has nothing else; a job with no
 * alert opens nothing.
 */
export function openStopId(
  alerts: Pick<JourneyAlertsResponse, 'jobs'>,
  wanted: { job: string | null; stop: string | null },
): string | undefined {
  if (wanted.stop) return wanted.stop;
  if (!wanted.job) return undefined;
  const job = alerts.jobs.find((each) => each.workflowId === wanted.job);
  const lines = (job?.steps ?? []).flatMap((step) => step.lines);
  const [first] = lines.toSorted(
    (a, b) =>
      Number(a.kind === 'waiting_on_sign_in') -
        Number(b.kind === 'waiting_on_sign_in') || b.stopped - a.stopped,
  );
  return first?.stopId;
}

/** The open alert's row and the rows either side of it, in the table's order. */
export function neighbours<Row extends { stopId: string }>(
  rows: readonly Row[],
  stopId: string | undefined,
): { row: Row | undefined; previous: Row | undefined; next: Row | undefined } {
  const index = rows.findIndex((row) => row.stopId === stopId);
  if (index < 0)
    return { row: undefined, previous: undefined, next: undefined };
  return {
    row: rows[index],
    previous: rows[index - 1],
    next: rows[index + 1],
  };
}

const DAY_MS = 86_400_000;
const PERIOD_DAYS: Record<JourneyAlertPeriod, number> = {
  '24h': 1,
  '7d': 7,
  '30d': 30,
};

function periodStart(period: JourneyAlertPeriod, now: Date) {
  return now.getTime() - PERIOD_DAYS[period] * DAY_MS;
}

/** The UTC days the period touches, oldest first, as the API keys `perDay`. */
export function periodDays(period: JourneyAlertPeriod, now: Date): string[] {
  const first = new Date(periodStart(period, now));
  const days: string[] = [];
  for (
    let day = Date.UTC(
      first.getUTCFullYear(),
      first.getUTCMonth(),
      first.getUTCDate(),
    );
    day <= now.getTime();
    day += DAY_MS
  )
    days.push(new Date(day).toISOString().slice(0, 10));
  return days;
}

/** A stop first seen inside the period is new. */
export function isNewInPeriod(
  firstSeenAt: string,
  period: JourneyAlertPeriod,
  now: Date,
): boolean {
  return Date.parse(firstSeenAt) >= periodStart(period, now);
}

/**
 * How many of a did-not-continue line's agents made no further request: the
 * line's answers are only those production tracking decided (`unknown`).
 */
export function untracked(
  line: Pick<JourneyAlertLine, 'stopped' | 'answers'>,
): number {
  return line.stopped - line.answers.reduce((sum, each) => sum + each.count, 0);
}

export type Change = { direction: 'up' | 'down' | 'same'; previous: number };

export function changeOf(current: number, previous: number): Change {
  return {
    direction: current > previous ? 'up' : current < previous ? 'down' : 'same',
    previous,
  };
}

/** A line of the stopped-per-day graph: one step and how agents stopped there. */
export type ChartedLine = {
  key: string;
  stepTitle: string;
  kind: Exclude<JourneyAlertLineKind, 'waiting_on_sign_in'>;
};

/**
 * The job's stopped agents per day, one series per step and line. Waiting on
 * sign-in is correct behaviour, not a stop, so it is never drawn.
 */
export function stoppedPerDay(
  job: Pick<JourneyAlertJob, 'steps' | 'perDay'>,
  days: readonly string[],
): {
  lines: ChartedLine[];
  points: { day: string; values: Record<string, number> }[];
} {
  const lines: ChartedLine[] = job.steps.flatMap((step) =>
    step.lines.flatMap((line) => {
      if (line.kind === 'waiting_on_sign_in') return [];
      if (
        !job.perDay.some(
          (one) => one.stepKey === step.key && one.kind === line.kind,
        )
      )
        return [];
      return [
        {
          key: `${step.key}:${line.kind}`,
          stepTitle: step.title ?? step.key,
          kind: line.kind,
        },
      ];
    }),
  );
  const points = days.map((day) => {
    const values: Record<string, number> = {};
    for (const line of lines) values[line.key] = 0;
    for (const one of job.perDay) {
      const key = `${one.stepKey}:${one.kind}`;
      if (one.day === day && key in values)
        values[key] = (values[key] ?? 0) + one.stopped;
    }
    return { day, values };
  });
  return { lines, points };
}

/** One agent at a stop: how many stopped there, and how many finished the job. */
export type AgentBeside = {
  name: string | null;
  model: string | null;
  stopped: number;
  finished: number;
};

const agentKey = (agent: Pick<JourneyAlertAgent, 'name' | 'model'>) =>
  JSON.stringify([agent.name, agent.model]);

/**
 * The agents that stopped at a job's stop beside the agents that finished the
 * job, one row per agent and model: an agent that only finished shows with 0
 * stopped. The most stopped first, then the most finished.
 */
export function agentsBeside(
  stopped: readonly JourneyAlertAgent[],
  finished: readonly JourneyAlertAgent[],
): AgentBeside[] {
  const rows = new Map<string, AgentBeside>();
  for (const agent of stopped)
    rows.set(agentKey(agent), {
      name: agent.name,
      model: agent.model,
      stopped: agent.count,
      finished: 0,
    });
  for (const agent of finished) {
    const row = rows.get(agentKey(agent));
    if (row) row.finished = agent.count;
    else
      rows.set(agentKey(agent), {
        name: agent.name,
        model: agent.model,
        stopped: 0,
        finished: agent.count,
      });
  }
  return [...rows.values()].sort(
    (a, b) => b.stopped - a.stopped || b.finished - a.finished,
  );
}
