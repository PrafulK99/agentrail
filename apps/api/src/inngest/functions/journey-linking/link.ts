import type { Inngest, TimeStr } from 'inngest';
import type { z } from 'zod';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import {
  JOURNEY_EVENTS_ARRIVED,
  JOURNEY_LINKING_CONTINUATION,
  JourneyLinkRefusedError,
  journeyEventsArrivedSchema,
  journeyLinkingContinuationSchema,
  type JourneyLinkingService,
  type LinkAttempt,
  type LinkOutcome,
} from '../../../modules/journey-linking/index.js';
import {
  duePassEventOf,
  type JourneyAlertsPassService,
} from '../../../modules/journey-alerts/index.js';
import { EventContractError } from '../../event-contract-error.js';

type AlertsDue = Pick<JourneyAlertsPassService, 'nextDueAt'>;

interface LinkingBudget {
  readonly maxSteps: number;
  readonly maxWorkMs: number;
}

// The worker already stops one link at five minutes. Yield after that much
// completed work, or 32 fast attempts, without dropping its fallback state.
const LINKING_BUDGET: LinkingBudget = { maxSteps: 32, maxWorkMs: 5 * 60_000 };
// Keep shorter collection opt-in until incremental replay matches whole-window linking.
export const DEFAULT_LINKING_ARRIVAL_WINDOW: TimeStr = '1m';
const WORKSPACE_KEY = 'event.data.workspaceId';

type StoredOutcome = Extract<LinkOutcome, { kind: 'linked' | 'skipped' }>;

/**
 * A step's outcome as Inngest replays it. During a rolling deploy, a run an
 * older deploy began replays the steps that deploy saved: some before
 * elapsedMs was recorded (their step count still bounds the handler; their
 * historical time is unknown), and a stored run's before `hasMoreCalls`,
 * which carry the count of calls left instead.
 */
type ReplayedOutcome = (
  | Exclude<LinkOutcome, StoredOutcome>
  | (Omit<StoredOutcome, 'hasMoreCalls'> &
      (
        | { readonly hasMoreCalls: boolean }
        | { readonly hasMoreCalls?: undefined; readonly callsLeft: number }
      ))
) & { readonly elapsedMs?: number };

/** Whether a stored run left calls, as it said then. */
function leftCalls(
  outcome: { readonly hasMoreCalls: boolean } | { readonly callsLeft: number },
): boolean {
  return 'hasMoreCalls' in outcome
    ? outcome.hasMoreCalls
    : outcome.callsLeft > 0;
}

/**
 * The first arrival notification admitted for a workspace starts a fixed
 * collection window. A run reads the workspace's earliest pending calls and
 * the journeys open to them, links them on a thread of its own, and stores
 * the journeys in place of the open ones (`JourneyLinkingService.link`).
 * A backlog with gaps longer than the linking window is linked a stretch
 * per run, oldest first.
 *
 * A window the linker refuses never ends the job: the service answers with
 * what to try next, half the calls down to one, then that call by proofs
 * alone, then skipping it, and the job makes each attempt a step of its own,
 * each reading afresh, so a worker that took five minutes to fail is not
 * repeated inside one step and attempts survive a restart. No refused window
 * keeps a workspace's calls pending. After a run stores anything, or the call
 * an attempt named turns out to be gone, the next starts from the normal size.
 *
 * Environment-scoped `concurrency` is shared by both triggers, with a global
 * admission cap, `capacity` (`RAW_LINK_CAPACITY`): how many workspaces link at
 * once across the environment. The workspace key prevents overlapping steps: two runs
 * of one workspace would each replace the other's journeys, and the second's write would be refused as
 * superseded anyway. A retry is safe: a run's read and write are each one
 * transaction, and a run that stored nothing left its calls pending.
 * In dual mode, the comparison can spend up to ten seconds waiting for
 * raw storage while it holds both slots.
 */
export function createJourneyLinkingFunction(
  inngest: Inngest,
  linking: JourneyLinkingService,
  capacity: number,
  budget = LINKING_BUDGET,
  arrivalWindow: TimeStr = DEFAULT_LINKING_ARRIVAL_WINDOW,
  alertsDue?: AlertsDue,
) {
  return createLinkingFunction(
    inngest,
    linking,
    {
      id: 'journey-linking-link',
      event: JOURNEY_EVENTS_ARRIVED,
      schema: journeyEventsArrivedSchema.transform((data) => ({
        ...data,
        attempt: null,
      })),
    },
    capacity,
    budget,
    alertsDue,
    arrivalWindow,
  );
}

export function createJourneyLinkingContinuationFunction(
  inngest: Inngest,
  linking: JourneyLinkingService,
  capacity: number,
  budget = LINKING_BUDGET,
  alertsDue?: AlertsDue,
) {
  return createLinkingFunction(
    inngest,
    linking,
    {
      id: 'journey-linking-continue',
      event: JOURNEY_LINKING_CONTINUATION,
      schema: journeyLinkingContinuationSchema,
    },
    capacity,
    budget,
    alertsDue,
  );
}

function createLinkingFunction(
  inngest: Inngest,
  linking: JourneyLinkingService,
  trigger: {
    readonly id: string;
    readonly event: string;
    readonly schema: z.ZodType<
      z.infer<typeof journeyLinkingContinuationSchema>
    >;
  },
  capacity: number,
  budget: LinkingBudget,
  alertsDue?: AlertsDue,
  arrivalWindow: TimeStr = DEFAULT_LINKING_ARRIVAL_WINDOW,
) {
  const fromArrival = trigger.event === JOURNEY_EVENTS_ARRIVED;
  return inngest.createFunction(
    {
      id: trigger.id,
      retries: 4,
      // Continuous arrivals could keep moving Inngest's debounce job even
      // past its timeout. Admit one wake per window and at most one live
      // arrival run per workspace. The ledger holds the work behind every wake.
      ...(fromArrival
        ? {
            rateLimit: { key: WORKSPACE_KEY, limit: 1, period: arrivalWindow },
            singleton: { key: WORKSPACE_KEY, mode: 'skip' },
          }
        : {}),
      // One active linking step per workspace and `capacity` steps across
      // the environment. The worker role's tasks are sized for 2,560 MiB per
      // worker thread, and a service running every role sets capacity to 1.
      concurrency: [
        {
          limit: 1,
          scope: 'env',
          key: '"journey-linking:workspace:" + event.data.workspaceId',
        },
        { limit: capacity, scope: 'env', key: '"journey-linking:capacity"' },
      ],
      triggers: [{ event: trigger.event }],
    },
    async ({ event, step, runId }) => {
      const parsed = trigger.schema.safeParse(event.data);
      if (!parsed.success)
        throw new EventContractError(
          'Journey linking was asked for with a malformed event',
          { cause: parsed.error },
        );
      const { orgId, workspaceId } = parsed.data;
      // Read after the window so a burst's last call is visible even if its
      // wake was rate-limited. Continuations carry a saved attempt and run
      // without an arrival delay.
      if (fromArrival) await step.sleep('collect-arrivals', arrivalWindow);
      // A run per stretch of pending calls, oldest first, each its own step,
      // until none is left behind a gap.
      const runs: string[] = [];
      const finish = async (outcome: LinkOutcome['kind'] | 'continued') => {
        if (runs.length > 0 && alertsDue) {
          const scope = { orgId, workspaceId };
          const dueAt = await step.run('next-alerts-due', () =>
            withDatabaseErrorTranslation(() => alertsDue.nextDueAt(scope)),
          );
          if (dueAt !== null)
            await step.sendEvent(
              'schedule-alerts-pass',
              duePassEventOf(scope, new Date(dueAt)),
            );
        }
        return { outcome, runs };
      };
      let attempt: LinkAttempt | undefined = parsed.data.attempt ?? undefined;
      let workMs = 0;
      for (
        let index = 0;
        index < budget.maxSteps && workMs < budget.maxWorkMs;
        index += 1
      ) {
        const asked = attempt;
        // Sequential: each run reads what the one before it stored.
        // eslint-disable-next-line no-await-in-loop
        const outcome: ReplayedOutcome = await step.run(
          `link-${String(index)}`,
          async () => {
            const started = performance.now();
            inngest.logger.info(
              { attemptKind: asked?.kind ?? 'whole', stepIndex: index },
              'journey linking attempt started',
            );
            const answer = await withDatabaseErrorTranslation(() =>
              linking.link({ orgId, workspaceId }, asked),
            );
            if (answer.kind === 'fall-back')
              inngest.logger.warn(
                {
                  err: new JourneyLinkRefusedError(
                    `The linker refused its window (${answer.refusal}): ${answer.detail}`,
                  ),
                  next: answer.next.kind,
                },
                'Journey linker refused an attempt',
              );
            const elapsedMs = Math.round(performance.now() - started);
            inngest.logger.info(
              {
                outcome: answer.kind,
                attemptKind: asked?.kind ?? 'whole',
                elapsedMs,
                // A run that stored says what is left and where its time
                // went: reading and linking, or the write holding the run lock.
                ...(answer.kind === 'linked' || answer.kind === 'skipped'
                  ? {
                      hasMoreCalls: answer.hasMoreCalls,
                      readLinkMs: answer.readLinkMs,
                      writeTxMs: answer.writeTxMs,
                    }
                  : {}),
                // A run that linked, or whose window was refused, also says
                // where that time went: the raw store, PostgreSQL or the worker.
                ...(answer.kind === 'linked' || answer.kind === 'fall-back'
                  ? {
                      readNewEventsMs: answer.readNewEventsMs,
                      readReachableMs: answer.readReachableMs,
                      readMembersMs: answer.readMembersMs,
                      readSnapshotsMs: answer.readSnapshotsMs,
                      linkWorkerMs: answer.linkWorkerMs,
                    }
                  : {}),
                // And how much of what it reopened it rewrote: a journey it
                // computed exactly as stored is left, not deleted and inserted.
                ...(answer.kind === 'linked'
                  ? {
                      newEvents: answer.newEvents,
                      unchangedJourneys: answer.unchangedJourneys,
                      deletedJourneys: answer.deletedJourneys,
                      insertedJourneys: answer.insertedJourneys,
                    }
                  : {}),
                ...(answer.kind === 'fall-back' ? { next: answer.next } : {}),
              },
              'journey linking attempt finished',
            );
            return { ...answer, elapsedMs };
          },
        );
        workMs += outcome.elapsedMs ?? 0;
        if (outcome.kind === 'fall-back') {
          attempt = outcome.next;
          continue;
        }
        if (outcome.kind === 'call-gone') {
          attempt = undefined;
          continue;
        }
        if (outcome.kind !== 'linked' && outcome.kind !== 'skipped')
          return finish(outcome.kind);
        runs.push(outcome.runId);
        if (!leftCalls(outcome)) return finish(outcome.kind);
        attempt = undefined;
      }
      // Await the durable send. A failed send fails this run visibly and leaves
      // the pending ledger untouched; retries replay earlier steps, and the
      // sweep remains a backstop even if this run exhausts all retries.
      await step.sendEvent('continue-linking', {
        id: `journey-linking-continue-${runId}`,
        name: JOURNEY_LINKING_CONTINUATION,
        data: {
          schemaVersion: 1,
          orgId,
          workspaceId,
          attempt: attempt ?? null,
        },
      });
      return finish('continued');
    },
  );
}
