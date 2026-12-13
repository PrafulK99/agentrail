import { InngestTestEngine } from '@inngest/test';
import { Inngest } from 'inngest';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';

import { createBrandVaultAttemptCancelledFunction } from '../../../../src/inngest/functions/brand-vaults/attempt-cancelled.js';
import { createBrandVaultAttemptFunction } from '../../../../src/inngest/functions/brand-vaults/attempt.js';
import {
  ATTEMPT_CAUSES,
  type AttemptService,
} from '../../../../src/modules/brand-vaults/attempts/attempt-service.js';
import { createNoopTelemetry } from '../../../../src/observability/reporter.js';
import { DiscoverySandboxStartError } from '../../../../src/ports/discovery-sandbox.js';

/**
 * The attempt function's own decisions: wait on Vercel, end a silent
 * attempt, stop the sandbox, and end the row when it is cancelled or fails.
 * The service is a recording stand-in; the rows' rules are proven on
 * PostgreSQL in `attempt-service.integration.test.ts`.
 */

const ORG = '019a0000-0000-7000-8000-0000000000a1';
const WORKSPACE = '019a0000-0000-7000-8000-0000000000b1';
const ATTEMPT = '019a0000-0000-7000-8000-0000000000c1';
const REQUESTED = {
  name: 'brand-vault/attempt.requested',
  data: {
    schemaVersion: 1,
    orgId: ORG,
    workspaceId: WORKSPACE,
    attemptId: ATTEMPT,
    parentRunId: '01KCALLER',
    // What Inngest adds to an invoked run's data, beside the caller's.
    _inngest: {
      source_app_id: 'argus-api',
      source_fn_id: 'argus-api-brand-vault-discovery',
      source_fn_v: 1,
      invoke_correlation_id: '01KCALLER.attempt',
    },
  },
};

type StartOutcome = Awaited<ReturnType<AttemptService['start']>>;

function service(starts: StartOutcome[], settled: 'reported' | 'overdue') {
  const calls = {
    starts: 0,
    settles: 0,
    ends: [] as string[],
    stops: [] as string[],
    /** The run id each start claimed the row with. */
    claims: [] as string[],
  };
  const attempts = {
    tokenSecret: 'unused',
    claimRun: (_scope: unknown, _id: string, runId: string) => {
      calls.claims.push(runId);
      return Promise.resolve();
    },
    start: () => {
      calls.starts += 1;
      const next = starts.shift();
      if (next === undefined) throw new Error('no start left');
      return Promise.resolve(next);
    },
    settle: () => {
      calls.settles += 1;
      return Promise.resolve(settled);
    },
    end: (_scope: unknown, _id: string, cause: string) => {
      calls.ends.push(cause);
      return Promise.resolve(true);
    },
    stop: (attemptId: string) => {
      calls.stops.push(attemptId);
      return Promise.resolve();
    },
  } as unknown as AttemptService;
  return { attempts, calls };
}

function inngest() {
  return new Inngest({
    id: 'brand-attempt-test',
    logger: pino({ enabled: false }),
  });
}

function engine(
  attempts: AttemptService,
  /** The wait's outcome: the reported event, or null at its timeout. */
  reported: boolean,
) {
  const client = inngest();
  return new InngestTestEngine({
    function: createBrandVaultAttemptFunction(client, {
      attempts,
      marginMs: 300_000,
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
                  name: 'brand-vault/attempt.reported',
                  data: { attemptId: ATTEMPT },
                }
              : null,
          ),
        ) as unknown as typeof ctx.step.waitForEvent,
        sleepUntil: vi.fn(() => Promise.resolve()),
      },
    }),
  });
}

describe('brand-vault-attempt', () => {
  it('waits on Vercel and asks again, never ending the attempt for it', async () => {
    const { attempts, calls } = service(
      [
        { kind: 'busy', retryAt: null },
        { kind: 'started', timeLimitMs: 1_200_000 },
      ],
      'reported',
    );
    const { result } = await engine(attempts, true).execute({
      events: [REQUESTED],
    });
    expect(result).toEqual({ attemptId: ATTEMPT, ended: 'reported' });
    expect(calls.starts).toBe(2);
    expect(calls.ends).toEqual([]);
    // Fails if someone stops the attempt's own run claiming its row: the
    // gone-runs sweep would ask Inngest about the opener, whose run ends
    // while this one still waits on Vercel. Each start claims it with the
    // run's own id (the test engine mints one per execution).
    expect(calls.claims).toEqual([
      expect.stringMatching(/^[0-9A-Z]{26}$/u),
      expect.stringMatching(/^[0-9A-Z]{26}$/u),
    ]);
  });

  it('ends a start refused for good as ours and stops the half-made sandbox', async () => {
    const { attempts, calls } = service(
      [
        {
          kind: 'not_started',
          error: new DiscoverySandboxStartError('Vercel refused the token'),
        },
      ],
      'reported',
    );
    const { result } = await engine(attempts, false).execute({
      events: [REQUESTED],
    });
    expect(result).toEqual({ attemptId: ATTEMPT, ended: 'not_started' });
    expect(calls.ends).toEqual([ATTEMPT_CAUSES.notStarted]);
    expect(calls.stops).toEqual([ATTEMPT]);
  });

  it.each([
    {
      case: 'a silent attempt ends as overdue',
      reported: false,
      settled: 'overdue',
    },
    {
      case: 'a reported attempt keeps its report',
      reported: true,
      settled: 'reported',
    },
  ] as const)(
    '$case, and its sandbox is stopped',
    async ({ reported, settled }) => {
      const { attempts, calls } = service(
        [{ kind: 'started', timeLimitMs: 1_200_000 }],
        settled,
      );
      const { result } = await engine(attempts, reported).execute({
        events: [REQUESTED],
      });
      expect(result).toEqual({ attemptId: ATTEMPT, ended: settled });
      expect(calls.settles).toBe(1);
      expect(calls.stops).toEqual([ATTEMPT]);
    },
  );
});

describe('ending an attempt whose function stopped', () => {
  it('a cancelled attempt ends as cancelled and its sandbox is stopped', async () => {
    const { attempts, calls } = service([], 'reported');
    const client = inngest();
    const attemptFunction = createBrandVaultAttemptFunction(client, {
      attempts,
      marginMs: 300_000,
      telemetry: createNoopTelemetry(),
    });
    await new InngestTestEngine({
      function: createBrandVaultAttemptCancelledFunction(client, {
        attempts,
        attemptFunction,
      }),
    }).execute({
      events: [
        {
          name: 'inngest/function.cancelled',
          data: {
            function_id: attemptFunction.id(client.id),
            run_id: '01KATTEMPT',
            event: REQUESTED,
          },
        },
      ],
    });
    expect(calls.ends).toEqual([ATTEMPT_CAUSES.cancelled]);
    expect(calls.stops).toEqual([ATTEMPT]);
  });

  it('an attempt whose function failed for good ends as ours, and its sandbox is stopped', async () => {
    const { attempts, calls } = service([], 'reported');
    const client = inngest();
    const { onFailure } = createBrandVaultAttemptFunction(client, {
      attempts,
      marginMs: 300_000,
      telemetry: createNoopTelemetry(),
    }).opts;
    if (onFailure === undefined) throw new Error('no failure handler');
    // The test engine runs no failure handler, so it runs as a function.
    await new InngestTestEngine({
      function: client.createFunction(
        {
          id: 'brand-vault-attempt-failure',
          triggers: [{ event: 'inngest/function.failed' }],
        },
        onFailure,
      ),
    }).execute({
      events: [
        {
          name: 'inngest/function.failed',
          data: {
            function_id: 'brand-attempt-test-brand-vault-attempt',
            run_id: '01KATTEMPT',
            error: { name: 'Error', message: 'step kept failing' },
            event: REQUESTED,
          },
        },
      ],
    });
    expect(calls.ends).toEqual([ATTEMPT_CAUSES.functionFailed]);
    expect(calls.stops).toEqual([ATTEMPT]);
  });
});
