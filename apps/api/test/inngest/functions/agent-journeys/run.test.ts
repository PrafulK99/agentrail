import { InngestTestEngine } from '@inngest/test';
import { Inngest } from 'inngest';
import pino from 'pino';
import { describe, expect, it } from 'vitest';

import { createAgentJourneyRunFunction } from '../../../../src/inngest/functions/agent-journeys/run.js';
import type { JourneyRunService } from '../../../../src/modules/agent-journeys/index.js';
import type { Telemetry } from '../../../../src/observability/reporter.js';
import { JourneySandboxStartError } from '../../../../src/ports/journey-sandbox.js';

const JOURNEY_ID = '019a0000-0000-7000-8000-0000000000aa';
const TIME_LIMIT_MS = 5 * 60_000;

/**
 * The function run once, its start answering `outcome` and its stop failing
 * with `stopError` when given, or its start step replayed from `savedStart`,
 * a result Inngest saved earlier; what it did, in order.
 */
async function run(
  outcome: Awaited<ReturnType<JourneyRunService['start']>>,
  stopError?: Error,
  savedStart?: unknown,
) {
  const done: string[] = [];
  const reported: unknown[] = [];
  const telemetry: Telemetry = {
    captureException: (error) => {
      reported.push(error);
    },
    startCheckIn: () => 'check-in',
    checkIn: () => undefined,
    flush: () => Promise.resolve(true),
  };
  const result = await new InngestTestEngine({
    function: createAgentJourneyRunFunction(
      new Inngest({ id: 'journey-run-test', logger: pino({ enabled: false }) }),
      {
        run: {
          start: () => {
            done.push('start');
            return Promise.resolve(outcome);
          },
          stop: () => {
            done.push('stop');
            return stopError ? Promise.reject(stopError) : Promise.resolve();
          },
          check: () => {
            done.push('check');
            return Promise.resolve({ endedSilent: true });
          },
        },
        timeLimitMs: TIME_LIMIT_MS,
        telemetry,
      },
    ),
  }).execute({
    ...(savedStart === undefined
      ? {}
      : { steps: [{ id: 'start', handler: () => savedStart }] }),
    events: [
      {
        name: 'agent-journeys/journey.waiting',
        data: { schemaVersion: 1, journeyId: JOURNEY_ID },
      },
    ],
    transformCtx: (ctx) => ({
      ...ctx,
      step: {
        ...ctx.step,
        sleep: ((_id: string, duration: number) => {
          done.push(`sleep ${String(duration)}`);
          return Promise.resolve();
        }) as typeof ctx.step.sleep,
      },
    }),
  });
  return { result, done: [...new Set(done)], reported };
}

describe('running a journey, through Inngest', () => {
  // Fails if someone drops the wait or the check after a start, or a retried
  // start's `started`: a journey whose sandbox went silent would stay
  // running for good, holding its company and task's place.
  it('waits out the sandbox time limit after a start, then checks', async () => {
    const { result, done } = await run({ kind: 'started' });

    expect(result.error).toBeUndefined();
    expect(done).toEqual(['start', `sleep ${String(TIME_LIMIT_MS)}`, 'check']);
  });

  // Fails if someone changes what the start step saves again: a run asleep
  // across that deploy wakes with the old result and must still be checked,
  // or its journey stays running and holds its company and task's place.
  it('checks a journey whose start was saved before a deploy', async () => {
    const { result, done } = await run(
      { kind: 'skipped' },
      undefined,
      'started',
    );

    expect(result.error).toBeUndefined();
    expect(done).toEqual([`sleep ${String(TIME_LIMIT_MS)}`, 'check']);
  });

  // Fails if someone stops reporting a sandbox that could not be started: it
  // ends the journey as a value, so nothing else reaches Sentry. Fails too if
  // someone drops the stop: a half-made sandbox would run to its time limit.
  it('reports a start that failed, stops its sandbox, and checks nothing', async () => {
    const error = new JourneySandboxStartError('Vercel refused the token');
    const { result, done, reported } = await run({
      kind: 'ended',
      cause: "The journey's sandbox could not be started.",
      error,
    });

    expect(result.error).toBeUndefined();
    expect(done).toEqual(['start', 'stop']);
    expect(reported).toEqual([error]);
  });

  // Fails if someone moves the stop back in front of the report: a revoked
  // token refuses the stop too, and the start's error was never reported
  // (2026-10-20 to 10-27, 62 journeys).
  it('reports a start that failed even when its stop fails too', async () => {
    const error = new JourneySandboxStartError('Vercel refused the token');
    const { done, reported } = await run(
      {
        kind: 'ended',
        cause: "The journey's sandbox could not be started.",
        error,
      },
      new Error('Vercel answered 403 Not authorized'),
    );

    expect(done).toEqual(['start', 'stop']);
    expect(reported[0]).toBe(error);
  });
});
