import { describe, expect, it } from 'vitest';

import {
  ABANDONED,
  COULD_NOT_START,
  decideOutcome,
  INTERRUPTED,
  RunInterruptedError,
  RunStartError,
  SEED_FAILED,
  setupFailure,
  SAVED_SIGN_IN_STALE,
  SIGN_IN_FAILED,
  STOPPED,
  type ContainerConclusion,
  type RunOutcome,
  type SetupExit,
} from '../src/execution/run-outcome.js';

/**
 * The one thing about an ending that no real run can demonstrate: a container
 * we stopped and a container that died on its own produce the same exit codes
 * and mean the opposite things. A single run can show one of the two, never
 * the pair, so the pair is proven here.
 *
 * That a stopped container's exit code cannot reach this function at all is
 * proven by the union it takes, not by a case below.
 *
 * An ending of ours is stored as a sentence the customer can read. What our
 * step said -- Docker's words here -- is the failure beside it, reported and
 * never stored: the rows below fail if it reaches the cause again.
 */
describe('deciding how a run ended', () => {
  const cases: ReadonlyArray<
    readonly [string, ContainerConclusion, number, RunOutcome]
  > = [
    [
      'we stopped it at its budget',
      { kind: 'stopped-by-us', reason: 'budget' },
      1800,
      {
        ending: 'time_limit_reached',
        cause: 'stopped at the 30 minute budget',
      },
    ],
    [
      'it exited 143 on its own',
      { kind: 'exited', exitCode: 143, outOfMemory: false },
      1800,
      { ending: 'agent_failed', cause: 'agent exited 143' },
    ],
    [
      'it finished by itself',
      { kind: 'exited', exitCode: 0, outOfMemory: false },
      1800,
      { ending: 'finished', cause: 'agent exited 0' },
    ],
    [
      'the agent failed',
      { kind: 'exited', exitCode: 1, outOfMemory: false },
      1800,
      { ending: 'agent_failed', cause: 'agent exited 1' },
    ],
    [
      'the kernel killed it for memory',
      { kind: 'exited', exitCode: 137, outOfMemory: true },
      1800,
      { ending: 'agent_failed', cause: 'agent exited 137 (out of memory)' },
    ],
    [
      // Docker never started a container, or the image inside it says it
      // never reached the agent -- a credential file it could not write.
      // Preparing the agent is ours, so this is a run that could not start
      // and is tried again, never an agent blamed for not executing.
      'the agent never started',
      {
        kind: 'never-started',
        failure: new RunStartError(
          "starting the agent's container failed: Unable to find image",
        ),
      },
      1800,
      { ending: 'could_not_start', cause: COULD_NOT_START },
    ],
    [
      'something of ours ended it after the agent started',
      {
        kind: 'interrupted',
        failure: new RunInterruptedError(
          "reading how the agent's container ended failed: daemon gone",
        ),
      },
      1800,
      { ending: 'interrupted', cause: INTERRUPTED },
    ],
    [
      'this host stopped it while shutting down',
      { kind: 'stopped-by-us', reason: 'shutdown' },
      1800,
      STOPPED,
    ],
    [
      // Identical to the budget row but for the reason. A run abandoned
      // because its lease moved on never reached any limit, and recording one
      // would record a limit the run never reached.
      'we stopped it because the attempt was no longer ours',
      { kind: 'stopped-by-us', reason: 'abandoned' },
      1800,
      ABANDONED,
    ],
    [
      'a budget that is not whole minutes is stated in seconds',
      { kind: 'stopped-by-us', reason: 'budget' },
      90,
      {
        ending: 'time_limit_reached',
        cause: 'stopped at the 90 second budget',
      },
    ],
  ];

  it.each(cases)('%s', (_name, conclusion, budgetSeconds, expected) => {
    expect(decideOutcome(conclusion, budgetSeconds)).toEqual(expected);
  });
});

/**
 * `argus-setup prepare`'s exit code is its contract with the runner (runtime
 * LLD 5.4): each cause of ours the customer reads in a sentence of its own,
 * and the named failure beside it is what is logged and reported.
 */
describe('deciding what a failed setup means', () => {
  // A row per cause. Fails if someone maps exit 4 to anything but the sign-in
  // sentence, exit 3 to anything but the seed's, exit 5 to anything but the
  // stale sign-in's (the API clears a state on those words alone), or lets
  // another exit of ours read as any of them.
  const cases: ReadonlyArray<
    readonly [string, SetupExit, RunOutcome | undefined, string | undefined]
  > = [
    [
      'it exited 0: the agent may start',
      { kind: 'exited', exitCode: 0, stderr: '' },
      undefined,
      undefined,
    ],
    [
      'a seed failed (exit 3)',
      { kind: 'exited', exitCode: 3, stderr: '' },
      { ending: 'could_not_start', cause: SEED_FAILED },
      'SeedRequestFailedError',
    ],
    [
      'the test account could not sign in (exit 4)',
      { kind: 'exited', exitCode: 4, stderr: '' },
      { ending: 'could_not_start', cause: SIGN_IN_FAILED },
      'TestAccountSignInError',
    ],
    [
      'the saved sign-in no longer works (exit 5)',
      { kind: 'exited', exitCode: 5, stderr: '' },
      { ending: 'could_not_start', cause: SAVED_SIGN_IN_STALE },
      'SavedSignInStaleError',
    ],
    [
      'it failed in a way of its own (exit 1)',
      {
        kind: 'exited',
        exitCode: 1,
        stderr: 'SyntaxError: Unexpected token in JSON',
      },
      { ending: 'could_not_start', cause: COULD_NOT_START },
      'ProxySetupError',
    ],
    [
      'Docker could not run it at all',
      {
        kind: 'failed',
        dockerError: 'Error response from daemon: No such container',
      },
      { ending: 'could_not_start', cause: COULD_NOT_START },
      'ProxySetupError',
    ],
  ];

  it.each(cases)('%s', (_name, exit, outcome, failureName) => {
    const failed = setupFailure(exit);
    expect(failed?.outcome).toEqual(outcome);
    expect(failed?.failure.name).toBe(failureName);
  });

  // Fails if someone puts the program's stderr into the customer's sentence.
  it("keeps the program's own words in the failure, never in the sentence", () => {
    const failed = setupFailure({
      kind: 'exited',
      exitCode: 1,
      stderr: 'SyntaxError: Unexpected token in JSON',
    });
    expect(failed?.failure.message).toContain('SyntaxError');
    expect(failed?.outcome.cause).not.toContain('SyntaxError');
  });
});
