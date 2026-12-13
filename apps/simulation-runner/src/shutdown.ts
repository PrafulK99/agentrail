import type { ClaimLoop, LoopObserver } from './claim/claim-loop.js';

/**
 * Stopping this host without leaving anything behind.
 *
 * **A container is Docker's child, not ours.** Killing this process leaves the
 * container running, orphaned, holding a credential, writing into a directory
 * nothing will ever collect. So shutdown is not optional tidying: it is the
 * only thing that stops a container we started.
 *
 *   SIGTERM arrives
 *     1. stop asking for work
 *     2. let every run finish writing its record and report its ending
 *     3. send the reports still queued for Sentry, briefly
 *     4. exit
 *
 *   the budget runs out first
 *     stop the containers anyway -- never leave one running -- with their
 *     grace period, store what each one recorded, and report each run
 *     `interrupted` so that another host picks it up
 *
 * One budget shared by both signals, and idempotent: a second SIGTERM while
 * the first is draining changes nothing, because the answer to "are you
 * stopping" is already yes.
 */
export function installRunnerShutdown(input: {
  readonly loop: ClaimLoop;
  readonly budgetMs: number;
  readonly observe: LoopObserver;
  /**
   * Sends what is queued for Sentry, bounded. Inside the time the machine
   * gives a stop past this budget, so a run's last report is not lost to the
   * exit it came just before.
   */
  readonly flush: () => Promise<void>;
  readonly onExit: (code: number) => void;
}): (reason?: string) => void {
  let draining: Promise<void> | undefined;

  const shutdown = (signal = 'SIGTERM'): void => {
    draining ??= (async () => {
      input.observe.event({ message: 'stopping', signal });
      input.loop.stopClaiming();

      const expired = setTimeout(() => {
        input.observe.event({
          message:
            'the shutdown budget expired, so every container is being stopped',
        });
        input.loop.abandonAll();
      }, input.budgetMs);
      // The timer must not be the reason the process stays alive.
      expired.unref();

      try {
        await input.loop.stopped;
        input.observe.event({ message: 'stopped' });
        await input.flush();
        input.onExit(0);
      } catch (error: unknown) {
        // The loop is built so this cannot happen. If it does, the containers
        // still have to go, and the exit code has to say something went wrong.
        input.observe.problem({ message: 'draining failed' }, error);
        input.loop.abandonAll();
        await input.flush();
        input.onExit(1);
      } finally {
        clearTimeout(expired);
        process.removeListener('SIGTERM', onSigterm);
        process.removeListener('SIGINT', onSigint);
      }
    })();
  };

  const onSigterm = (): void => {
    shutdown('SIGTERM');
  };
  const onSigint = (): void => {
    shutdown('SIGINT');
  };
  process.on('SIGTERM', onSigterm);
  process.on('SIGINT', onSigint);

  return shutdown;
}
