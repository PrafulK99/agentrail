import type { SdkSetupAssignment } from '@agentrail/contracts';

import type { ClaimLoop, LoopObserver, RunningAttempt } from './claim-loop.js';
import { ControlPlaneError } from './control-client.js';
import type { SetupControlClient } from './setup-control-client.js';

/**
 * The setup pool's loop (`AGENTRAIL_WORK_POOL=sdk_setup`): ask for one SDK setup
 * attempt, run it, report it, ask again. Each setup host has one slot (HLD
 * Q1), so one attempt runs at a time, and nothing else is ever asked for: a
 * setup runner claims no simulation work, and a simulation runner no setup.
 *
 * Its heartbeat renews the attempt's lease from the claim until it has been
 * reported; an answer that the lease is lost stops the attempt at once,
 * which then sends nothing. A beat that fails is not a lost lease, and the
 * next one asks again.
 */
export interface SetupLoopDependencies {
  readonly runnerId: string;
  readonly control: SetupControlClient;
  /** Runs one attempt. Injected so the loop is exercised without Docker. */
  readonly attempt: (assignment: SdkSetupAssignment) => RunningAttempt;
  /** A third of the API's 90-second lease, so two beats can be lost. */
  readonly heartbeatMs: number;
  /** How long a service waits after an empty claim. */
  readonly idlePollMs: number;
  readonly observe: LoopObserver;
  /** Cancellable, so shutdown does not wait out an idle poll. */
  readonly wait: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** The heartbeat the setup pool's lease is renewed on. */
export const SETUP_HEARTBEAT_MS = 30_000;

/** A slot's claims that may fail in a row before its job ends unanswered. */
const SLOT_CLAIM_ATTEMPTS = 3;

export function startSetupClaimLoop(
  deps: SetupLoopDependencies,
  exitWhenEmpty: boolean,
): ClaimLoop & { readonly exhausted: boolean } {
  const claiming = new AbortController();
  let exhausted = false;
  let forced = false;
  let current: RunningAttempt | undefined;

  const runOne = async (assignment: SdkSetupAssignment): Promise<void> => {
    const { attemptId } = assignment;
    deps.observe.event({ message: 'claimed a setup attempt', attemptId });
    const running = deps.attempt(assignment);
    current = running;
    if (forced) running.abandon('stopping');
    let stopped = false;
    const beat = setInterval(() => {
      deps.control
        .heartbeat({ runnerId: deps.runnerId, attemptId })
        .then((lease) => {
          if (lease.kind !== 'lost' || stopped) return;
          // The API ended it, or gave it to another runner: stopping the
          // container is what keeps two hosts from spending on one attempt.
          deps.observe.event({
            message: 'the lease moved on, so this setup attempt was abandoned',
            attemptId,
          });
          running.abandon('lost');
        })
        .catch((error: unknown) => {
          const ids = { attemptId };
          if (error instanceof ControlPlaneError && error.refused) {
            deps.observe.problem(
              { message: 'the control plane refused a heartbeat', ...ids },
              error,
            );
            return;
          }
          deps.observe.retrying(
            { message: 'a heartbeat did not reach the control plane', ...ids },
            error,
          );
        });
    }, deps.heartbeatMs);
    beat.unref();
    try {
      await running.finished;
    } catch (error: unknown) {
      // An attempt absorbs its own failures; one that throws anyway is a
      // defect, recorded, and its lease returns it to the queue.
      deps.observe.problem(
        {
          message: 'a setup attempt failed outside its own error handling',
          attemptId,
        },
        error,
      );
    } finally {
      stopped = true;
      clearInterval(beat);
      current = undefined;
    }
  };

  const stopped = (async () => {
    let failures = 0;
    let lastFailure: unknown;
    while (!claiming.signal.aborted) {
      let assignment: SdkSetupAssignment | null | undefined;
      try {
        // One claim after another, never two at once.
        ({ assignment } = await deps.control.claim({
          runnerId: deps.runnerId,
        }));
        failures = 0;
      } catch (error: unknown) {
        failures += 1;
        lastFailure = error;
        if (exitWhenEmpty && failures >= SLOT_CLAIM_ATTEMPTS) throw error;
        if (
          !exitWhenEmpty &&
          error instanceof ControlPlaneError &&
          error.refused
        ) {
          deps.observe.problem(
            { message: 'the control plane refused a setup claim' },
            error,
          );
        } else {
          deps.observe.retrying(
            { message: 'could not claim a setup attempt' },
            error,
          );
        }
      }
      if (assignment) {
        // Started even if a stop arrived during the claim: the attempt is
        // already this runner's, and stopping it now ends it `interrupted`
        // with its clone token revoked, rather than leaving it to lapse.
        await runOne(assignment);
        continue;
      }
      if (assignment === null && exitWhenEmpty) {
        exhausted = true;
        break;
      }
      await deps.wait(deps.idlePollMs, claiming.signal);
    }
    if (exitWhenEmpty && failures > 0)
      throw new UnansweredSetupClaimError(lastFailure);
  })();

  return {
    stopped,
    get exhausted() {
      return exhausted;
    },
    stopClaiming: () => {
      claiming.abort();
    },
    abandonAll: () => {
      forced = true;
      current?.abandon('stopping');
    },
  };
}

class UnansweredSetupClaimError extends Error {
  override readonly name = 'UnansweredSetupClaimError';

  constructor(cause: unknown) {
    super('the setup slot stopped with an unanswered claim', { cause });
  }
}
