import { InngestTestEngine } from '@inngest/test';
import { Inngest } from 'inngest';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';

import { createBrandVaultCaptureCancelledFunction } from '../../../../src/inngest/functions/brand-vaults/capture-cancelled.js';
import { createBrandVaultCaptureFunction } from '../../../../src/inngest/functions/brand-vaults/capture.js';
import type { CaptureSandboxService } from '../../../../src/modules/brand-vaults/capture-service.js';
import { createNoopTelemetry } from '../../../../src/observability/reporter.js';
import { CaptureSandboxStartError } from '../../../../src/ports/capture-sandbox.js';

/**
 * The capture function's own decisions: wait on Vercel, end a refused
 * start, stop the sandbox however the request ends, and never end a
 * request for silence (research does). The service is a recording
 * stand-in; the rows' rules are proven on PostgreSQL in
 * `capture-sandbox.integration.test.ts`.
 */

const ORG = '019a0000-0000-7000-8000-0000000000a1';
const WORKSPACE = '019a0000-0000-7000-8000-0000000000b1';
const REQUEST = '019a0000-0000-7000-8000-0000000000c1';
const REQUESTED = {
  name: 'brand-vault/capture.requested',
  data: {
    schemaVersion: 1,
    orgId: ORG,
    workspaceId: WORKSPACE,
    captureRequestId: REQUEST,
    researchRunId: '019a0000-0000-7000-8000-0000000000d1',
  },
};

type StartOutcome = Awaited<ReturnType<CaptureSandboxService['start']>>;

function service(starts: StartOutcome[]) {
  const calls = {
    starts: 0,
    unstarted: 0,
    waitingEnded: 0,
    stops: [] as string[],
  };
  const captures = {
    tokenSecret: 'unused',
    start: () => {
      calls.starts += 1;
      const next = starts.shift();
      if (next === undefined) throw new Error('no start left');
      return Promise.resolve(next);
    },
    endUnstarted: () => {
      calls.unstarted += 1;
      return Promise.resolve();
    },
    endWaiting: () => {
      calls.waitingEnded += 1;
      return Promise.resolve();
    },
    stop: (id: string) => {
      calls.stops.push(id);
      return Promise.resolve();
    },
  } as unknown as CaptureSandboxService;
  return { captures, calls };
}

function inngest() {
  return new Inngest({
    id: 'brand-capture-test',
    logger: pino({ enabled: false }),
  });
}

function engine(captures: CaptureSandboxService, reported: boolean) {
  return new InngestTestEngine({
    function: createBrandVaultCaptureFunction(inngest(), {
      captures,
      telemetry: createNoopTelemetry(),
    }),
    transformCtx: (ctx) => ({
      ...ctx,
      step: {
        ...ctx.step,
        // A mocked wait's event fails Inngest's own validation in the test
        // engine, so the wait is answered here.
        waitForEvent: vi.fn(() =>
          Promise.resolve(
            reported
              ? {
                  name: 'brand-vault/capture.reported',
                  data: { captureRequestId: REQUEST },
                }
              : null,
          ),
        ) as unknown as typeof ctx.step.waitForEvent,
        sleepUntil: vi.fn(() => Promise.resolve()),
      },
    }),
  });
}

describe('brand-vault-capture', () => {
  it('waits on Vercel and asks again', async () => {
    // Fails if someone ends the request when Vercel asks to wait.
    const { captures, calls } = service([
      { kind: 'busy', retryAt: null },
      { kind: 'started', timeLimitMs: 900_000 },
    ]);
    const { result } = await engine(captures, true).execute({
      events: [REQUESTED],
    });
    expect(result).toEqual({ captureRequestId: REQUEST, ended: 'reported' });
    expect(calls.starts).toBe(2);
    expect(calls.unstarted).toBe(0);
  });

  it('ends a start refused for good and stops the half-made sandbox', async () => {
    // Fails if someone leaves a refused request claimed: research would
    // wait out its silence buffer for a capture that never ran.
    const { captures, calls } = service([
      {
        kind: 'not_started',
        error: new CaptureSandboxStartError('Vercel refused the token'),
      },
    ]);
    const { result } = await engine(captures, false).execute({
      events: [REQUESTED],
    });
    expect(result).toEqual({ captureRequestId: REQUEST, ended: 'not_started' });
    expect(calls.unstarted).toBe(1);
    expect(calls.stops).toEqual([REQUEST]);
  });

  it('stops the sandbox of a silent request without ending the request', async () => {
    // Fails if someone ends the row at the wait's timeout: research's
    // silence rule is the one place a silent request ends.
    const { captures, calls } = service([
      { kind: 'started', timeLimitMs: 900_000 },
    ]);
    const { result } = await engine(captures, false).execute({
      events: [REQUESTED],
    });
    expect(result).toEqual({ captureRequestId: REQUEST, ended: 'reported' });
    expect(calls.unstarted + calls.waitingEnded).toBe(0);
    expect(calls.stops).toEqual([REQUEST]);
  });
});

describe('a capture function that stopped', () => {
  it('a cancelled one has its sandbox stopped', async () => {
    const { captures, calls } = service([]);
    const client = inngest();
    const captureFunction = createBrandVaultCaptureFunction(client, {
      captures,
      telemetry: createNoopTelemetry(),
    });
    await new InngestTestEngine({
      function: createBrandVaultCaptureCancelledFunction(client, {
        captures,
        captureFunction,
      }),
    }).execute({
      events: [
        {
          name: 'inngest/function.cancelled',
          data: {
            function_id: captureFunction.id(client.id),
            run_id: '01KCAPTURE',
            event: REQUESTED,
          },
        },
      ],
    });
    expect(calls.stops).toEqual([REQUEST]);
  });

  it.each([
    { name: 'Error', unstarted: 0 },
    { name: 'CaptureSandboxUnavailableError', unstarted: 1 },
  ])(
    'one that failed for good with $name ends a still-waiting request and stops its sandbox',
    async ({ name, unstarted }) => {
      // Fails if someone only stops the sandbox: a request left waiting holds
      // research for ever, since no event will start it again.
      const { captures, calls } = service([]);
      const client = inngest();
      const { onFailure } = createBrandVaultCaptureFunction(client, {
        captures,
        telemetry: createNoopTelemetry(),
      }).opts;
      if (onFailure === undefined) throw new Error('no failure handler');
      // The test engine runs no failure handler, so it runs as a function.
      await new InngestTestEngine({
        function: client.createFunction(
          {
            id: 'brand-vault-capture-failure',
            triggers: [{ event: 'inngest/function.failed' }],
          },
          onFailure,
        ),
      }).execute({
        events: [
          {
            name: 'inngest/function.failed',
            data: {
              function_id: 'brand-capture-test-brand-vault-capture',
              run_id: '01KCAPTURE',
              error: { name, message: 'step kept failing' },
              event: REQUESTED,
            },
          },
        ],
      });
      expect(calls.waitingEnded).toBe(1);
      // Fails if someone ends only a waiting row: a start Vercel kept failing
      // already claimed its row, which research would wait on as silence for
      // 40 minutes and then blame on the sandbox.
      expect(calls.unstarted).toBe(unstarted);
      expect(calls.stops).toEqual([REQUEST]);
    },
  );
});
