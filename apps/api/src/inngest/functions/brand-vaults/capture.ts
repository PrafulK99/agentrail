import type { Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import { ORGANIZATION_RUNS_STOPPED } from '../../../modules/auth-sync-operations/index.js';
import {
  CAPTURE_REPORT_WAIT_MS,
  type CaptureSandboxService,
} from '../../../modules/brand-vaults/capture-service.js';
import {
  CAPTURE_REPORTED,
  CAPTURE_REQUESTED,
  RESEARCH_ENDED,
  captureRequestedSchema,
  type CaptureRequested,
} from '../../../modules/brand-vaults/version-events.js';
import {
  reportException,
  type Telemetry,
} from '../../../observability/reporter.js';
import { EventContractError } from '../../event-contract-error.js';

/** The event's data, or the contract error that names what was wrong. */
export function parseCaptureRequested(
  data: Readonly<Record<string, unknown>>,
): CaptureRequested {
  const parsed = captureRequestedSchema.safeParse(data);
  if (!parsed.success)
    throw new EventContractError('Brand Vault capture contract failed', {
      cause: parsed.error,
    });
  return parsed.data;
}

/** Vercel gave no time to ask again: the start of the next minute (as an attempt waits). */
function nextMinute(now: Date): Date {
  const next = new Date(now);
  next.setUTCSeconds(0, 0);
  next.setUTCMinutes(next.getUTCMinutes() + 1);
  return next;
}

/**
 * One capture request read in a Vercel Sandbox, from its start to its
 * sandbox's stop, the shape of
 * `brand-vault-attempt`. The sandbox reports to the API itself; the
 * report's `capture.reported` only wakes this function, which then stops
 * the sandbox. It never ends the row for silence: research does that, in
 * one place.
 *
 * Vercel's "wait" is slept on and asked again, with the row back to waiting
 * meanwhile, so the wait is never counted as silence. A start refused for
 * good ends the request with the worker's could-not-start cause, which
 * research reads as a failed round; it is logged and reported to Sentry
 * here.
 *
 * Research sends `research.ended` when its run ends in any way, so the
 * function stops with its run (`cancelOn`), and
 * `brand-vault-capture-cancelled` stops the sandbox. After a successful run
 * that cancel usually finds the function already done. A run that fails
 * after its retries ends a still-waiting row in `onFailure`, so research
 * does not wait on it for ever, and stops the sandbox. A start Vercel kept
 * failing (`CaptureSandboxUnavailableError` after every retry) has already
 * claimed its row, so that row is ended as not started too: research would
 * otherwise wait out its silence and blame the sandbox.
 */
export function createBrandVaultCaptureFunction(
  inngest: Inngest,
  input: {
    readonly captures: CaptureSandboxService;
    readonly telemetry: Telemetry;
  },
) {
  const { captures } = input;
  return inngest.createFunction(
    {
      id: 'brand-vault-capture',
      retries: 4,
      triggers: [{ event: CAPTURE_REQUESTED }],
      cancelOn: [
        {
          event: RESEARCH_ENDED,
          if: 'async.data.runId == event.data.researchRunId',
        },
        {
          event: ORGANIZATION_RUNS_STOPPED,
          if: 'async.data.orgId == event.data.orgId',
        },
      ],
      onFailure: async ({ event, step }) => {
        const { orgId, workspaceId, captureRequestId } = parseCaptureRequested(
          (event.data.event as { data: Readonly<Record<string, unknown>> })
            .data,
        );
        await step.run('end-waiting', () =>
          withDatabaseErrorTranslation(() =>
            captures.endWaiting({ orgId, workspaceId }, captureRequestId),
          ),
        );
        const error = event.data.error as { name?: string };
        if (error.name === 'CaptureSandboxUnavailableError')
          await step.run('end-unstarted', () =>
            withDatabaseErrorTranslation(() =>
              captures.endUnstarted({ orgId, workspaceId }, captureRequestId),
            ),
          );
        await step.run('stop-sandbox', () => captures.stop(captureRequestId));
      },
    },
    async ({ event, step }) => {
      const { orgId, workspaceId, captureRequestId } = parseCaptureRequested(
        event.data,
      );
      const scope = { orgId, workspaceId };

      // Each refusal from Vercel is one more start and one sleep: the steps
      // run one after another by design.
      /* eslint-disable no-await-in-loop */
      for (let tries = 1; ; tries += 1) {
        const started = await step.run(`start-${String(tries)}`, async () => {
          const outcome = await withDatabaseErrorTranslation(() =>
            captures.start(scope, captureRequestId),
          );
          if (outcome.kind !== 'not_started') return outcome;
          // The row reads the worker's sentence; Vercel's words are logged.
          inngest.logger.error(
            { err: outcome.error, captureRequestId },
            "the capture's sandbox could not be started",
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
              captures.endUnstarted(scope, captureRequestId),
            ),
          );
          await step.run('stop-unstarted-sandbox', () =>
            captures.stop(captureRequestId),
          );
          return { captureRequestId, ended: 'not_started' as const };
        }
        if (started.kind === 'ended') {
          // An earlier try may have made the sandbox before the request
          // ended; a sandbox already gone is left as it is.
          await step.run('stop-sandbox', () => captures.stop(captureRequestId));
          return { captureRequestId, ended: 'ended' as const };
        }

        // A report sent before the wait began is missed by it; research
        // reads the row, and the sandbox is stopped either way.
        await step.waitForEvent('wait-for-report', {
          event: CAPTURE_REPORTED,
          timeout: CAPTURE_REPORT_WAIT_MS,
          if: `async.data.captureRequestId == '${captureRequestId}'`,
        });
        await step.run('stop-sandbox', () => captures.stop(captureRequestId));
        return { captureRequestId, ended: 'reported' as const };
      }
      /* eslint-enable no-await-in-loop */
    },
  );
}
