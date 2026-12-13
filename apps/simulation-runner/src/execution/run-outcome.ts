import {
  SAVED_SIGN_IN_STALE,
  type SimulationRunEnding,
} from '@agentrail/contracts';

/**
 * The sentence a customer reads for a run that could not start because of a
 * step of ours. What that step said is logged and reported, never stored:
 * Docker's stderr, a path on this host or a gateway's answer means nothing to
 * the person who asked for the run, and some of it is ours to keep.
 */
export const COULD_NOT_START =
  'This run could not start because of a problem on our side. Run it again, and contact support if it continues.';

/**
 * The sentence for a run whose agent had started and that something on our
 * side ended. Its technical reason goes where `COULD_NOT_START`'s does.
 */
export const INTERRUPTED =
  'This run stopped early because of a problem on our side. Run it again, and contact support if it continues.';

/**
 * The causes of `could_not_start` the runner names in their own sentence
 * (runtime LLD 12). The fourth, an unusable test key, is the API's:
 * the runner never receives such a run.
 */
export const SEED_FAILED =
  'The run could not start: a request that sets up the test account failed.';
export const SIGN_IN_FAILED =
  'The run could not start: the test account could not sign in.';
export { SAVED_SIGN_IN_STALE };
export const BROWSER_DID_NOT_START =
  'The run could not start: its browser did not start.';
export const OVERLAY_REFUSED =
  "The run could not start: the workflow's starting files include a link or a path outside the project.";

/**
 * `argus-setup prepare` exited 3: a seed request was answered other than
 * 2xx, or not at all. Its line in `setup.jsonl` holds what came back.
 */
export class SeedRequestFailedError extends Error {
  override readonly name = 'SeedRequestFailedError';
}

/**
 * `argus-setup prepare` exited 4: the test account's sign-in ended on a
 * signed-out page, a second factor or an error, or a restored state landed on
 * a second factor, an error or a page that did not load.
 */
export class TestAccountSignInError extends Error {
  override readonly name = 'TestAccountSignInError';
}

/**
 * `argus-setup prepare` exited 5: the saved sign-in no longer works -- the
 * restored state's signed-in page is signed out (a login or session-expired
 * page), or the sign-in token's check was answered 401 or 403. The API clears
 * the state and asks getting in to renew it.
 */
export class SavedSignInStaleError extends Error {
  override readonly name = 'SavedSignInStaleError';
}

/**
 * The run's browser would not start: its image would not pull, its container
 * would not start, or it ended before its CDP endpoint was up.
 */
export class BrowserStartError extends Error {
  override readonly name = 'BrowserStartError';
}

/**
 * The workflow's overlay holds a link, an absolute path, a `..` or something
 * that is not a file or a directory, so nothing of it was unpacked.
 */
export class OverlayRefusedError extends Error {
  override readonly name = 'OverlayRefusedError';
}

/**
 * `argus-setup` failed in a way of its own -- any exit but 0, 3, 4 and 5 -- or
 * could not be run in the proxy container at all. Its stderr is kept here.
 */
export class ProxySetupError extends Error {
  override readonly name = 'ProxySetupError';
}

/** How the preparing step `argus-setup prepare` ended. */
export type SetupExit =
  | {
      readonly kind: 'exited';
      readonly exitCode: number;
      readonly stderr: string;
    }
  | { readonly kind: 'failed'; readonly dockerError: string };

/**
 * What a failed `argus-setup prepare` means for the run, by the program's
 * exit code, which is its contract with the runner (runtime LLD 5.4): the
 * ending, the customer's sentence and the named failure. Undefined when it
 * exited 0.
 */
export function setupFailure(
  exit: SetupExit,
): { readonly outcome: RunOutcome; readonly failure: Error } | undefined {
  if (exit.kind === 'failed') {
    return {
      outcome: { ending: 'could_not_start', cause: COULD_NOT_START },
      failure: new ProxySetupError(
        `running argus-setup prepare in the proxy container failed: ${exit.dockerError}`,
      ),
    };
  }
  switch (exit.exitCode) {
    case 0:
      return undefined;
    case 3:
      return {
        outcome: { ending: 'could_not_start', cause: SEED_FAILED },
        failure: new SeedRequestFailedError(
          `a seed request failed (argus-setup prepare exited 3): ${exit.stderr}`,
        ),
      };
    case 4:
      return {
        outcome: { ending: 'could_not_start', cause: SIGN_IN_FAILED },
        failure: new TestAccountSignInError(
          `the test account could not sign in (argus-setup prepare exited 4): ${exit.stderr}`,
        ),
      };
    case 5:
      return {
        outcome: { ending: 'could_not_start', cause: SAVED_SIGN_IN_STALE },
        failure: new SavedSignInStaleError(
          `the saved sign-in no longer works (argus-setup prepare exited 5): ${exit.stderr}`,
        ),
      };
    default:
      return {
        outcome: { ending: 'could_not_start', cause: COULD_NOT_START },
        failure: new ProxySetupError(
          `argus-setup prepare exited ${String(exit.exitCode)}: ${exit.stderr}`,
        ),
      };
  }
}

/**
 * Our own step failed before the agent ran: the run ends `could_not_start`,
 * and this, in that step's own words, is logged and reported.
 */
export class RunStartError extends Error {
  override readonly name = 'RunStartError';
  /** The image being started from, when an image is what failed. */
  readonly image: string | undefined;

  constructor(
    message: string,
    options: { readonly cause?: unknown; readonly image?: string } = {},
  ) {
    super(message, 'cause' in options ? { cause: options.cause } : undefined);
    this.image = options.image;
  }
}

/**
 * Something on our side ended a run whose agent had started: the run ends
 * `interrupted`, and this is logged and reported.
 */
export class RunInterruptedError extends Error {
  override readonly name = 'RunInterruptedError';
}

/**
 * Part of a run's record could not be collected or stored. The record says
 * so in a sentence; this names each file and what refused it.
 */
export class RunRecordError extends Error {
  override readonly name = 'RunRecordError';
}

/**
 * How a container's life ended, as facts the runner observed rather than as a
 * conclusion. This is a union rather than a record with a `stoppedByUs` flag
 * on purpose: the runner *knows* when it sent the stop, and expressing that as
 * its own variant makes it impossible for an exit code to out-rank it.
 *
 * The distinction is not academic. A container we stopped at its budget exits
 * 143 when its entrypoint honours SIGTERM, 137 when it does not and Docker
 * kills it, and 0 when the entrypoint tidies up and returns cleanly. An agent
 * that was never touched can produce every one of those codes on its own, and
 * they mean the opposite thing.
 */
export type ContainerConclusion =
  /**
   * We sent the stop, and why we sent it decides the ending. The budget is a
   * time limit reached; losing the lease, or this host stopping, is something
   * outside the agent ending a run it was still working on, and calling that
   * a time limit would record a limit the run never reached.
   */
  | { readonly kind: 'stopped-by-us'; readonly reason: 'budget' }
  | { readonly kind: 'stopped-by-us'; readonly reason: 'abandoned' }
  | { readonly kind: 'stopped-by-us'; readonly reason: 'shutdown' }
  | {
      readonly kind: 'exited';
      readonly exitCode: number;
      readonly outOfMemory: boolean;
    }
  /**
   * The agent never ran. Either Docker never started a container, or the
   * image itself says it never got that far -- a credential file it could not
   * write, a tool missing from the image. Both are our step failing before the
   * agent, and the run rules forbid recording either as the agent's.
   * The failure is whichever of them said so, in its own words.
   */
  | { readonly kind: 'never-started'; readonly failure: RunStartError }
  /**
   * The agent had started and something outside it ended the run: the
   * container outlived the client we were reading through, the network proxy
   * ended under it, or we could not find out how it ended. `could_not_start`
   * would be false -- it did start -- and `agent_failed` would blame the agent
   * for our own blindness, which the run rules both forbid.
   */
  | { readonly kind: 'interrupted'; readonly failure: RunInterruptedError };

export interface RunOutcome {
  readonly ending: SimulationRunEnding;
  /**
   * What the customer reads. For an ending of the agent's -- it finished, it
   * failed, it ran out of time -- the agent's own exit or the budget we
   * enforced, which are the run's evidence. For an ending of ours, one of the
   * fixed sentences above; what actually went wrong is the failure beside it.
   * Never invented: a cause that names a condition which did not happen sends
   * people debugging the wrong thing.
   */
  readonly cause: string;
}

/**
 * `interrupted`, never `could_not_start`: something outside the agent ended
 * this attempt, and the run itself has not failed -- the control plane gave it
 * to somebody else.
 */
export const ABANDONED: RunOutcome = {
  ending: 'interrupted',
  cause:
    'This attempt was abandoned because the run was given to another runner.',
};

/**
 * This host stopped the attempt before it could end. `interrupted`, like an
 * abandoned one, and for the same reason: something outside the agent ended
 * it, and the run itself has not failed, so it is tried again.
 */
export const STOPPED: RunOutcome = {
  ending: 'interrupted',
  cause: 'This attempt was stopped because its runner was shutting down.',
};

export function decideOutcome(
  conclusion: ContainerConclusion,
  timeBudgetSeconds: number,
): RunOutcome {
  switch (conclusion.kind) {
    case 'stopped-by-us':
      return stoppedByUs(conclusion.reason, timeBudgetSeconds);
    case 'exited':
      if (conclusion.exitCode === 0) {
        return { ending: 'finished', cause: 'agent exited 0' };
      }
      return {
        ending: 'agent_failed',
        cause: conclusion.outOfMemory
          ? `agent exited ${String(conclusion.exitCode)} (out of memory)`
          : `agent exited ${String(conclusion.exitCode)}`,
      };
    case 'never-started':
      return { ending: 'could_not_start', cause: COULD_NOT_START };
    case 'interrupted':
      return { ending: 'interrupted', cause: INTERRUPTED };
  }
}

function stoppedByUs(
  reason: 'budget' | 'abandoned' | 'shutdown',
  timeBudgetSeconds: number,
): RunOutcome {
  switch (reason) {
    case 'budget':
      return {
        ending: 'time_limit_reached',
        cause: `stopped at the ${describeBudget(timeBudgetSeconds)} budget`,
      };
    case 'abandoned':
      return ABANDONED;
    case 'shutdown':
      return STOPPED;
  }
}

function describeBudget(seconds: number): string {
  return seconds % 60 === 0
    ? `${String(seconds / 60)} minute`
    : `${String(seconds)} second`;
}
