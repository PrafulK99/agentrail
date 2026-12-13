import { describe, expect, it } from 'vitest';
import type {
  JourneyAlertJob,
  JourneyAlertLine,
  JourneyAlertLineKind,
  JourneyAlertOutsideStop,
} from '@agentrail/contracts';
import {
  agentsBeside,
  openStopId,
  periodDays,
  selectAlert,
  stoppedPerDay,
} from './model';

function line(kind: JourneyAlertLineKind, stopId: string): JourneyAlertLine {
  return {
    kind,
    stopped: 1,
    previousStopped: 0,
    answers: [],
    agents: [],
    proven: 1,
    inferred: 0,
    stopId,
    firstSeenAt: '2026-11-15T09:00:00.000Z',
    replay: null,
  };
}

function job(
  workflowId: string,
  lines: JourneyAlertLine[],
  perDay: JourneyAlertJob['perDay'] = [],
): JourneyAlertJob {
  const counts = { counted: 1, finished: 0, stopped: 1, waitingOnSignIn: 0 };
  return {
    workflowId,
    title: workflowId,
    ...counts,
    previous: counts,
    proven: 1,
    inferred: 0,
    agents: [],
    perDay,
    steps: [{ key: 'send', title: 'Send the email', inJob: true, lines }],
  };
}

const outside: JourneyAlertOutsideStop = {
  stopId: 'stop_out',
  surface: 'api',
  host: 'api.mailer.test',
  answer: '404',
  stopped: 1,
  previousStopped: 0,
  agents: [],
  proven: 1,
  inferred: 0,
  perDay: [],
  firstSeenAt: '2026-11-15T09:00:00.000Z',
  replay: null,
};
const alerts = {
  jobs: [
    job('wf_send', [line('refused', 'stop_send')]),
    job('wf_verify', [
      line('refused', 'stop_verify_refused'),
      line('did_not_continue', 'stop_verify_after'),
    ]),
  ],
  outside: [outside],
};

describe('which job or stop the page opens', () => {
  // Fails if someone looks a linked stop up on the step instead of its lines,
  // so a Slack link to a second line opens the most-stopped job instead.
  it('opens the job holding the linked line, with that line open', () => {
    const selection = selectAlert(alerts, {
      job: null,
      stop: 'stop_verify_after',
    });
    expect(selection).toMatchObject({
      kind: 'job',
      job: { workflowId: 'wf_verify' },
      stopId: 'stop_verify_after',
    });
  });

  // Fails if an outside group's link is read as a job's.
  it('opens a linked outside group', () => {
    expect(selectAlert(alerts, { job: null, stop: 'stop_out' })).toEqual({
      kind: 'outside',
      stop: outside,
    });
  });
  // Fails if a link to a job is ignored in favour of the first job.
  it('opens a linked job with no stop open', () => {
    expect(selectAlert(alerts, { job: 'wf_verify', stop: null })).toMatchObject(
      { kind: 'job', job: { workflowId: 'wf_verify' }, stopId: undefined },
    );
  });
});

describe('the stopped-per-day graph', () => {
  // Fails if someone lets waiting on sign-in into the stopped graph: it is
  // correct behaviour, never a stop.
  it('draws refused lines and leaves waiting on sign-in out', () => {
    const chart = stoppedPerDay(
      job(
        'wf_send',
        [
          line('refused', 'stop_refused'),
          line('waiting_on_sign_in', 'stop_sign_in'),
        ],
        [
          { day: '2026-11-15', stepKey: 'send', kind: 'refused', stopped: 2 },
          {
            day: '2026-11-15',
            stepKey: 'send',
            kind: 'waiting_on_sign_in',
            stopped: 5,
          },
        ],
      ),
      ['2026-11-15'],
    );
    expect(chart.lines.map((each) => each.kind)).toEqual(['refused']);
    expect(chart.points).toEqual([
      { day: '2026-11-15', values: { 'send:refused': 2 } },
    ]);
  });
});

describe('who stopped beside who finished', () => {
  // Fails if someone lists only the agents that stopped, dropping an agent
  // that finished every time ("Claude Code: 0 stopped, 12 finished").
  it('keeps an agent that only finished, with 0 stopped', () => {
    expect(
      agentsBeside(
        [{ name: 'Codex', model: 'gpt-5.5', count: 9 }],
        [
          { name: 'Codex', model: 'gpt-5.5', count: 2 },
          { name: 'Claude Code', model: 'claude-sonnet-5.5', count: 12 },
        ],
      ),
    ).toEqual([
      { name: 'Codex', model: 'gpt-5.5', stopped: 9, finished: 2 },
      {
        name: 'Claude Code',
        model: 'claude-sonnet-5.5',
        stopped: 0,
        finished: 12,
      },
    ]);
  });
});

describe('the days a period draws', () => {
  // Fails if the last 24 hours drop the day before when they cross midnight
  // UTC, hiding that day's stopped agents from the graph.
  it('draws both UTC days the last 24 hours touch', () => {
    expect(periodDays('24h', new Date('2026-11-15T09:00:00Z'))).toEqual([
      '2026-11-14',
      '2026-11-15',
    ]);
  });
});

describe('the alert a link opens', () => {
  // Fails if a Slack link naming only a job (`?job=`) stops opening one of
  // its alerts, opens its first line or a sign-in wait instead of the alert
  // with the most stopped agents, or opens an alert for a job it does not
  // name.
  it('opens the most-stopped alert of a job named alone', () => {
    const named = {
      jobs: [
        job('wf_send', [
          { ...line('waiting_on_sign_in', 'stop_wait'), stopped: 9 },
          { ...line('refused', 'stop_refused'), stopped: 2 },
          { ...line('did_not_continue', 'stop_after'), stopped: 5 },
        ]),
      ],
    };
    expect(openStopId(named, { job: 'wf_send', stop: null })).toBe(
      'stop_after',
    );
    expect(openStopId(named, { job: 'wf_send', stop: 'stop_refused' })).toBe(
      'stop_refused',
    );
    expect(
      openStopId(named, { job: 'wf_missing', stop: null }),
    ).toBeUndefined();
    expect(openStopId(named, { job: null, stop: null })).toBeUndefined();
  });
});
