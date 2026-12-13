import { afterEach, describe, expect, it } from 'vitest';

import type { ClaimLoop } from '../src/claim/claim-loop.js';
import { installRunnerShutdown } from '../src/shutdown.js';

/**
 * Stopping this host without leaving anything behind.
 *
 * A container is Docker's child, not this process's. Killing the runner
 * leaves the container running, orphaned, holding a provider credential and
 * writing into a directory nothing will ever collect — so shutdown is not
 * tidying, it is the only thing that stops a container this host started.
 *
 * The real signal path belongs to a child-process test; what is here is the
 * decision this file owns: when to stop asking, when to give up waiting, and
 * what the process exits with.
 */

const installed: Array<() => void> = [];
afterEach(() => {
  // Each install adds process listeners; a test that leaves them attached
  // makes the next one fire twice.
  for (const shutdown of installed) shutdown();
  installed.length = 0;
  process.removeAllListeners('SIGTERM');
  process.removeAllListeners('SIGINT');
});

interface Harness {
  readonly loop: ClaimLoop;
  readonly exits: number[];
  stopClaimingCalls: number;
  abandonAllCalls: number;
  finish(): void;
  install(budgetMs?: number): () => void;
}

function harness(): Harness {
  let settle: (() => void) | undefined;
  const state = {
    stopClaimingCalls: 0,
    abandonAllCalls: 0,
    exits: [] as number[],
  };

  const loop: ClaimLoop = {
    stopped: new Promise<void>((resolve) => {
      settle = resolve;
    }),
    stopClaiming: () => {
      state.stopClaimingCalls += 1;
    },
    abandonAll: () => {
      state.abandonAllCalls += 1;
    },
  };

  return {
    loop,
    get exits() {
      return state.exits;
    },
    get stopClaimingCalls() {
      return state.stopClaimingCalls;
    },
    set stopClaimingCalls(value: number) {
      state.stopClaimingCalls = value;
    },
    get abandonAllCalls() {
      return state.abandonAllCalls;
    },
    set abandonAllCalls(value: number) {
      state.abandonAllCalls = value;
    },
    finish: () => settle?.(),
    install: (budgetMs = 60_000) => {
      const shutdown = installRunnerShutdown({
        loop,
        budgetMs,
        observe: {
          event: () => undefined,
          problem: () => undefined,
          retrying: () => undefined,
        },
        flush: () => Promise.resolve(),
        onExit: (code) => state.exits.push(code),
      });
      installed.push(shutdown);
      return shutdown;
    },
  };
}

const settle = async (times = 20): Promise<void> => {
  for (let index = 0; index < times; index += 1) await Promise.resolve();
};

describe('stopping the host', () => {
  it('stops asking for work, waits for the runs, and exits zero', async () => {
    const h = harness();
    const shutdown = h.install();

    shutdown();
    await settle();
    expect(h.stopClaimingCalls).toBe(1);
    // Still draining: an in-flight run gets to finish writing and report.
    expect(h.exits).toEqual([]);

    h.finish();
    await settle();
    expect(h.exits).toEqual([0]);
    // Nothing was killed: the runs ended on their own.
    expect(h.abandonAllCalls).toBe(0);
  });

  /**
   * The budget is what makes "never leave a container running" true. A run
   * that will not finish must not hold the host open indefinitely: its
   * container is stopped and the run reported `interrupted`, so another host
   * takes it.
   */
  it('stops every container when the budget expires', async () => {
    const h = harness();
    const shutdown = h.install(1);

    shutdown();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(h.abandonAllCalls).toBe(1);
    // Still not exited — the runs are being stopped, not abandoned by us.
    expect(h.exits).toEqual([]);

    h.finish();
    await settle();
    expect(h.exits).toEqual([0]);
  });

  /**
   * The signal itself, not the function it registers.
   *
   * Every other test here calls the returned function directly, which is the
   * right shape for what they prove — when to stop asking, when to give up
   * waiting, what to exit with — but it leaves `process.on('SIGTERM', …)` and
   * its `SIGINT` twin as two lines nothing runs. Both were deleted and all
   * four still passed: a runner that ignores SIGTERM outright, on the one
   * process whose shutdown is the only thing that stops a container.
   *
   * Emitting on `process` proves the listener is attached to the right event.
   * It does not prove the operating system delivers it to this process, which
   * needs a child; that is a separate gap and it is written down as one.
   */
  it.each(['SIGTERM', 'SIGINT'] as const)(
    'drains on a real %s rather than only when called directly',
    async (signal) => {
      const h = harness();
      h.install();

      process.emit(signal);
      await settle();
      expect(h.stopClaimingCalls).toBe(1);

      h.finish();
      await settle();
      expect(h.exits).toEqual([0]);
    },
  );
});
