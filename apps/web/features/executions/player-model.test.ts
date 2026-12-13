import type {
  SimulationJourneyBrowser,
  SimulationJourneyStep,
  SimulationNetworkRow,
} from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';
import { journeyReport } from './journey-report';
import { journey } from '../../test/executions/journey-fixture';
import {
  idleLeft,
  idleSkip,
  nearestRequest,
  playerRequests,
  replayActivity,
  terminalCommand,
  typedSoFar,
} from './player-model';

// A journey whose steps start at these seconds, in one stage, each doing
// what the fixture's first step did unless it names its own action.
function journeyOf(
  ...placed: { start: number; action?: SimulationJourneyStep['action'] }[]
) {
  const [first] = journey.stages[0]?.entries[0]?.steps ?? [];
  if (first === undefined) throw new Error('the fixture has no first step');
  const end = placed.at(-1)?.start ?? 0;
  const steps = placed.map(({ start, action }, index) => ({
    ...first,
    seq: index + 1,
    lastSeq: index + 1,
    count: 1,
    startSeconds: start,
    action: action ?? first.action,
  }));
  return journeyReport({
    ...journey,
    seconds: end,
    stages: [
      {
        stage: 'understand',
        state: 'reached',
        seconds: end,
        entries: [{ after: null, startSeconds: 0, seconds: end, steps }],
      },
    ],
  });
}

const journeyAt = (...starts: number[]) =>
  journeyOf(...starts.map((start) => ({ start })));

const browser = (
  inputs: Extract<SimulationJourneyBrowser, { pages: unknown }>['inputs'],
) => ({ video: false, videoStartSeconds: null, pages: [], inputs });

describe('idle countdown', () => {
  // Ten seconds, then three, then seven between the steps' starts.
  const report = journeyAt(0, 10, 13, 20);

  it.each([
    // Inside the ten-second gap: idle, counting down to the next step.
    [0, 10],
    [4.5, 5.5],
    // Three seconds from 10 to 13 is the agent working, not idle.
    [11, null],
    // Seven seconds from 13 to 20: idle again.
    [15, 5],
    // At or past the last step nothing follows, so it is never idle.
    [20, null],
  ])('at %s seconds has %s seconds of idle left', (playhead, left) => {
    expect(idleLeft(report, playhead)).toBe(left);
  });
});

describe('skip idle', () => {
  // Two, then eight, then one second between the moments something happened.
  const activity = { moments: [0, 2, 10, 11], clicks: [] };

  it.each([
    // Eight seconds from 2 to 10 with nothing in it: jump to half a second
    // before 10, so the next step is seen arriving.
    [2.1, 9.5],
    [5, 9.5],
    // Two seconds from 0 to 2 is the agent working, not idle.
    [1, null],
    // Resumed 1.3 s before 10: landing at 9.5 would save under a second, so
    // the rest of the gap plays out.
    [8.7, null],
    // Past the last moment nothing follows.
    [11, null],
  ])('at %s seconds jumps to %s', (playhead, target) => {
    expect(idleSkip(activity, playhead, 11, 4)).toBe(target);
  });

  it('never jumps past the end of the recording', () => {
    // A moment logged after the end, at 40, leaves a gap that runs past it.
    const late = { moments: [0, 2, 40], clicks: [] };
    expect(idleSkip(late, 3, 20, 4)).toBe(20);
    expect(idleSkip(late, 20, 20, 4)).toBeNull();
  });

  it('lets a click’s ripple run before skipping on', () => {
    // A click at 5, its cursor setting off at 4, then nothing until 20. At
    // 4× the ripple's second is 4 s of the run: no skip until 9.
    const clicked = { moments: [0, 4, 5, 20], clicks: [5] };
    expect(idleSkip(clicked, 5.016, 20, 4)).toBeNull();
    expect(idleSkip(clicked, 8.9, 20, 4)).toBeNull();
    expect(idleSkip(clicked, 9, 20, 4)).toBe(19.5);
  });

  it('counts a click and the cursor setting off for it as something happening', () => {
    const activity = replayActivity(
      journeyAt(0, 10),
      browser([{ seconds: 6, kind: 'click', x: 10, y: 10 }]),
    );
    // The cursor sets off at 5 for the click at 6: skipping to 9.5 would
    // jump over both, and skipping to 5.5 over the glide.
    expect(idleSkip(activity, 1, 10, 0)).toBe(4.5);
  });

  it('times a click where the replay shows it, not where the browser logged it', () => {
    // A step off the browser at 0, the browser from 10; the click logged at
    // 5 is shown a second into the browser step.
    const { moments, clicks } = replayActivity(
      journeyOf({ start: 0 }, { start: 10, action: 'browse' }, { start: 20 }),
      browser([{ seconds: 5, kind: 'click', x: 10, y: 10 }]),
    );
    expect(moments).toEqual([0, 10, 11, 20]);
    expect(clicks).toEqual([11]);
  });

  it('leaves out clicks logged before the start or after the end, before placing them', () => {
    // Placed first, the click at -0.5 would move onto the browser step at
    // 10 and show at 11, and the one at 20.5 would set the cursor off at
    // 19.5, inside the recording.
    const { moments, clicks } = replayActivity(
      journeyOf({ start: 0 }, { start: 10, action: 'browse' }, { start: 20 }),
      browser([
        { seconds: -0.5, kind: 'click', x: 10, y: 10 },
        { seconds: 20.5, kind: 'click', x: 10, y: 10 },
      ]),
    );
    expect(moments).toEqual([0, 10, 20]);
    expect(clicks).toEqual([]);
  });

  it('leaves out moments logged before the start or after the end', () => {
    const { moments } = replayActivity(
      journeyAt(0, 10),
      browser([
        { seconds: -2, kind: 'type', characters: 3 },
        { seconds: 14, kind: 'type', characters: 3 },
      ]),
    );
    expect(moments).toEqual([0, 10]);
  });
});

describe('what a terminal scene shows', () => {
  const [first] = journey.stages[0]?.entries[0]?.steps ?? [];
  if (first === undefined) throw new Error('the fixture has no first step');

  it('shows a fetched page by its address and a search by its words, never the call', () => {
    expect(
      terminalCommand({
        ...first,
        action: 'web_fetch',
        input: '{"url":"https://example.com/docs","prompt":"find the key"}',
        web: {
          kind: 'page',
          url: 'https://example.com/docs',
          found: 'task',
          site: null,
        },
      }),
    ).toEqual({ command: 'https://example.com/docs', target: null });
    expect(
      terminalCommand({
        ...first,
        action: 'web_search',
        input: '{"query":"email api","allowed_domains":["example.com"]}',
        web: { kind: 'search', query: 'email api' },
      }),
    ).toEqual({ command: 'email api', target: null });
  });

  it('shows any other step by its call, with what it named besides', () => {
    expect(
      terminalCommand({
        ...first,
        action: 'install',
        input: 'npm install',
        subject: 'mailer',
        web: null,
      }),
    ).toEqual({ command: 'npm install', target: 'mailer' });
  });

  it('shows search words that only contain braces', () => {
    expect(
      terminalCommand({
        ...first,
        action: 'web_search',
        web: { kind: 'search', query: 'mailer template {name} variable' },
      }),
    ).toEqual({ command: 'mailer template {name} variable', target: null });
  });

  it.each([
    ['a fetch with no page read', { action: 'web_fetch' as const, web: null }],
    [
      'a search with no words read',
      { action: 'web_search' as const, web: null },
    ],
    [
      'a search whose words are its arguments',
      {
        action: 'web_search' as const,
        web: {
          kind: 'search' as const,
          query: '{"query":"email api","allowed_domains":["example.com"]}',
        },
      },
    ],
    [
      'a fetch whose address is no web address',
      {
        action: 'web_fetch' as const,
        web: {
          kind: 'page' as const,
          url: 'the pricing page',
          found: 'task' as const,
          site: null,
        },
      },
    ],
    [
      'a fetch of an address that is not http',
      {
        action: 'web_fetch' as const,
        web: {
          kind: 'page' as const,
          url: 'file:///etc/hosts',
          found: 'task' as const,
          site: null,
        },
      },
    ],
    [
      'a fetch whose address is not written out http(s)://',
      {
        action: 'web_fetch' as const,
        web: {
          kind: 'page' as const,
          url: 'https:example.com',
          found: 'task' as const,
          site: null,
        },
      },
    ],
  ])('shows no call for %s, never the raw call', (_, fields) => {
    expect(
      terminalCommand({
        ...first,
        ...fields,
        input: '{"url":"https://example.com","prompt":"read the secret"}',
      }),
    ).toEqual({ command: null, target: null });
  });
});

describe('a terminal step typed out', () => {
  it.each([
    // A long step types its call over its first second and a half.
    ['curl https://example.com', 0, 30, ''],
    ['curl https://example.com', 0.75, 30, 'curl https:/'],
    ['curl https://example.com', 2, 30, 'curl https://example.com'],
    // A one-second step types it over its first half second.
    ['ls -la', 0.25, 1, 'ls '],
    ['ls -la', 0.5, 1, 'ls -la'],
  ])(
    '%s, %s s into a %s s step, shows %o',
    (command, elapsed, length, shown) => {
      expect(typedSoFar(command, elapsed, length)).toBe(shown);
    },
  );
});

const row = (
  fields: Partial<Extract<SimulationNetworkRow, { type: 'exchange' }>>,
): SimulationNetworkRow => ({
  seq: 1,
  at: '2026-10-18T09:05:00.000Z',
  phase: 'agent',
  startedAt: '2026-10-18T09:01:00.000Z',
  type: 'exchange',
  method: 'GET',
  url: 'https://example.com/',
  status: 200,
  ms: 120,
  sent: 0,
  received: 512,
  decrypted: true,
  keyPlaced: false,
  ...fields,
});

describe('requests on the player clock', () => {
  const origin = Date.parse('2026-10-18T09:00:00.000Z');

  it('places each agent request by when it began, in that order', () => {
    const requests = playerRequests(
      [
        // Written long after it began: placed by its start, not its line.
        row({ seq: 7, startedAt: '2026-10-18T09:00:30.000Z' }),
        row({ seq: 3, startedAt: '2026-10-18T09:00:12.500Z' }),
        row({ seq: 1, phase: 'setup', startedAt: '2026-10-18T08:59:00.000Z' }),
        {
          seq: 2,
          at: '2026-10-18T09:00:20.000Z',
          phase: 'agent',
          startedAt: '2026-10-18T09:00:20.000Z',
          type: 'tcp',
          port: 5432,
          sent: 10,
          received: 10,
        },
      ],
      origin,
    );
    expect(requests.map((request) => [request.seq, request.seconds])).toEqual([
      [3, 12.5],
      [7, 30],
    ]);
  });

  it.each([
    [{ status: 200 }, false],
    [{ status: 302 }, false],
    [{ status: 404 }, true],
    [{ status: 503 }, true],
    [{ status: undefined, error: 'connection reset' }, true],
  ])('marks %o failed: %s', (fields, failed) => {
    expect(playerRequests([row(fields)], origin)[0]?.failed).toBe(failed);
  });

  it('finds the request that began nearest the playhead', () => {
    const requests = playerRequests(
      [
        row({ seq: 1, startedAt: '2026-10-18T09:00:02.000Z' }),
        row({ seq: 2, startedAt: '2026-10-18T09:00:10.000Z' }),
        row({ seq: 3, startedAt: '2026-10-18T09:00:30.000Z' }),
      ],
      origin,
    );
    expect(nearestRequest(requests, 0)).toBe(0);
    expect(nearestRequest(requests, 9)).toBe(1);
    expect(nearestRequest(requests, 25)).toBe(2);
    expect(nearestRequest([], 5)).toBe(-1);
  });
});
