import type { Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import {
  ATTEMPT_CAUSES,
  type AttemptService,
} from '../../../modules/brand-vaults/attempts/index.js';
import {
  ATTEMPT_REPORTED,
  ATTEMPT_REQUESTED,
  attemptRequestedSchema,
  type AttemptEnded,
  type AttemptRequested,
} from '../../../modules/brand-vaults/attempts/attempt-events.js';
import {
  reportException,
  type Telemetry,
} from '../../../observability/reporter.js';
import { EventContractError, invokedData } from '../../event-contract-error.js';
import { ORGANIZATION_RUNS_STOPPED } from '../../../modules/auth-sync-operations/index.js';
import { FUNCTION_CANCELLED } from './research-cancelled.js';

/**
 * The invoke data, or the contract error that names what was wrong. The
 * function is reached only through `step.invoke`, whose run carries Inngest's
 * `_inngest` key beside the caller's fields, so the strict schema reads the
 * caller's own data.
 */
export function parseAttemptRequested(
  data: Readonly<Record<string, unknown>>,
): AttemptRequested {
  const parsed = attemptRequestedSchema.safeParse(invokedData(data));
  if (!parsed.success)
    throw new EventContractError('Brand attempt contract failed', {
      cause: parsed.error,
    });
  return parsed.data;
}

/** Vercel gave no time to ask again: the start of the next minute. */
function nextMinute(now: Date): Date {
  const next = new Date(now);
  next.setUTCSeconds(0, 0);
  next.setUTCMinutes(next.getUTCMinutes() + 1);
  return next;
}

/**
 * Cancelled with the run that invoked it: Inngest's cancel event of the run
 * whose id the invoke carried as `parentRunId`. An attempt, getting in and
 * keys each carry it, so cancelling discovery reaches every attempt it
 * started, through getting in's and keys' own cancels.
 */
export const CANCELLED_WITH_CALLER = [
  {
    event: FUNCTION_CANCELLED,
    if: 'async.data.run_id == event.data.parentRunId',
  },
  {
    event: ORGANIZATION_RUNS_STOPPED,
    if: 'async.data.orgId == event.data.orgId',
  },
];

/**
 * One brand discovery attempt, from its sandbox's start to its ending. A caller opens the row and invokes this; the
 * sandbox reports to the API itself, and the report's `attempt.reported`
 * only wakes this function early. The row is the truth, so after the wait it
 * is read: still unended, the attempt ends as ours. The sandbox is stopped
 * either way.
 *
 * Vercel's "wait" (its quota, its rate, an image being prepared) is slept on
 * and asked again, never spending a retry and never ending the attempt. A start refused for good ends the attempt as ours, is logged and
 * reported to Sentry here, and its half-made sandbox is stopped in a step of
 * its own, as a journey's is.
 *
 * Cancelling the caller cancels this (`cancelOn`, matched on the caller's
 * run id), and `brand-vault-attempt-cancelled` ends the row. A run that
 * fails after its retries ends its row in `onFailure` and wakes whoever
 * waits on the attempt.
 */
export function createBrandVaultAttemptFunction(
  inngest: Inngest,
  input: {
    readonly attempts: AttemptService;
    /** The recorder's time after the agent's budget, in milliseconds. */
    readonly marginMs: number;
    readonly telemetry: Telemetry;
  },
) {
  const { attempts } = input;
  return inngest.createFunction(
    {
      id: 'brand-vault-attempt',
      retries: 4,
      triggers: [{ event: ATTEMPT_REQUESTED }],
      cancelOn: CANCELLED_WITH_CALLER,
      onFailure: async ({ event, step }) => {
        const { orgId, workspaceId, attemptId } = parseAttemptRequested(
          (event.data.event as { data: Readonly<Record<string, unknown>> })
            .data,
        );
        const scope = { orgId, workspaceId };
        // The service sends `attempt.reported` when it ends the row.
        await step.run('end-failed', () =>
          withDatabaseErrorTranslation(() =>
            attempts.end(scope, attemptId, ATTEMPT_CAUSES.functionFailed),
          ),
        );
        await step.run('stop-sandbox', () => attempts.stop(attemptId));
      },
    },
    async ({ event, step, runId }): Promise<AttemptEnded> => {
      const request = parseAttemptRequested(event.data);
      const { orgId, workspaceId, attemptId } = request;
      const scope = { orgId, workspaceId };

      // Each refusal from Vercel is one more start and one sleep: the steps
      // run one after another by design.
      /* eslint-disable no-await-in-loop */
      for (let tries = 1; ; tries += 1) {
        const started = await step.run(`start-${String(tries)}`, async () => {
          // This run owns the row from here, so the gone-runs sweep asks
          // Inngest about the run that ends it, not the one that opened it.
          await withDatabaseErrorTranslation(() =>
            attempts.claimRun(scope, attemptId, runId),
          );
          const outcome = await withDatabaseErrorTranslation(() =>
            attempts.start(scope, attemptId, request),
          );
          if (outcome.kind !== 'not_started') return outcome;
          // The row reads our sentence; Vercel's words are logged.
          inngest.logger.error(
            { err: outcome.error, attemptId },
            "the attempt's sandbox could not be started",
          );
          reportException(input.telemetry, outcome.error);
          return { kind: 'not_started' } as const;
        });
        if (started.kind === 'busy') {
          await step.sleepUntil(
            `wait-for-vercel-${String(tries)}`,
            started.retryAt === null
              ? nextMinute(new Date())
              : new Date(started.retryAt),
          );
          continue;
        }
        if (started.kind === 'not_started') {
          await step.run('end-unstarted', () =>
            withDatabaseErrorTranslation(() =>
              attempts.end(scope, attemptId, ATTEMPT_CAUSES.notStarted),
            ),
          );
          await step.run('stop-unstarted-sandbox', () =>
            attempts.stop(attemptId),
          );
          return { attemptId, ended: 'not_started' };
        }
        if (started.kind === 'ended') {
          // An earlier try may have made the sandbox before the attempt
          // ended; a sandbox already gone is left as it is.
          await step.run('stop-sandbox', () => attempts.stop(attemptId));
          return { attemptId, ended: 'reported' };
        }

        await step.waitForEvent('wait-for-report', {
          event: ATTEMPT_REPORTED,
          timeout: started.timeLimitMs + input.marginMs,
          if: `async.data.attemptId == '${attemptId}'`,
        });
        // A report sent before the wait began is missed by it: the row says.
        const ended = await step.run('settle', () =>
          withDatabaseErrorTranslation(() => attempts.settle(scope, attemptId)),
        );
        await step.run('stop-sandbox', () => attempts.stop(attemptId));
        return { attemptId, ended };
      }
      /* eslint-enable no-await-in-loop */
    },
  );
}
