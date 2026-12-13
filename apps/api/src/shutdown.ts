export const SHUTDOWN_BUDGET_MS = 60_000;

/** Shutdown could not finish cleanly: its budget ran out, or a flush failed. */
export class ShutdownError extends Error {
  override readonly name = 'ShutdownError';
}

// A request admitted just before the signal may legally run to the ordinary
// route deadline, which is the same 60 seconds. Without a reserve the drain
// consumes the whole budget and telemetry and logs are lost precisely when a
// slow shutdown is worth diagnosing.
export const SHUTDOWN_FLUSH_RESERVE_MS = 5_000;

export interface ShutdownOptions {
  closeApp: () => Promise<void>;
  flushTelemetry: (remainingMs: number) => Promise<boolean>;
  flushLogger: (remainingMs: number) => Promise<void>;
  budgetMs?: number;
}

function remainingBudget(deadline: number): number {
  return deadline - Date.now();
}

async function withinBudget<T>(
  operation: Promise<T>,
  deadline: number,
): Promise<T> {
  const remainingMs = remainingBudget(deadline);
  if (remainingMs <= 0) {
    // eslint-disable-next-line argus/no-swallowed-errors, argus/no-unexamined-catch -- best-effort: abandoning work the exhausted budget no longer waits for; shutdown has already failed on the budget, and a later rejection must not report a second failure
    void operation.catch(() => undefined);
    throw new ShutdownError('Shutdown budget exhausted');
  }

  let timeout: ReturnType<typeof setTimeout> | undefined;
  const expiry = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(
      () => reject(new ShutdownError('Shutdown budget exhausted')),
      remainingMs,
    );
  });
  try {
    return await Promise.race([operation, expiry]);
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
  }
}

async function shutdown(options: ShutdownOptions): Promise<void> {
  const budgetMs = options.budgetMs ?? SHUTDOWN_BUDGET_MS;
  const deadline = Date.now() + budgetMs;
  // Cap the reserve at a small fraction so it never dominates a short budget.
  // At the production budget the constant applies unchanged.
  const drainDeadline =
    deadline - Math.min(SHUTDOWN_FLUSH_RESERVE_MS, Math.floor(budgetMs / 8));
  let firstFailure: unknown;
  const run = async (
    operation: () => Promise<void>,
    stepDeadline: number,
  ): Promise<void> => {
    try {
      await withinBudget(operation(), stepDeadline);
    } catch (error) {
      firstFailure ??= error;
    }
  };

  // An exhausted drain is recorded, not rethrown here: the reserve exists so
  // telemetry and logs still flush after a drain that ran out of time.
  await run(options.closeApp, drainDeadline);
  const remainingForTelemetry = remainingBudget(deadline);
  if (remainingForTelemetry <= 0) {
    firstFailure ??= new ShutdownError('Shutdown budget exhausted');
  } else {
    await run(async () => {
      if (!(await options.flushTelemetry(remainingForTelemetry))) {
        throw new ShutdownError('Telemetry flush failed');
      }
    }, deadline);
  }
  const remainingForLogger = remainingBudget(deadline);
  if (remainingForLogger <= 0) {
    firstFailure ??= new ShutdownError('Shutdown budget exhausted');
  } else {
    await run(() => options.flushLogger(remainingForLogger), deadline);
  }

  if (firstFailure) {
    throw firstFailure instanceof Error
      ? firstFailure
      : new ShutdownError('Shutdown cleanup failed');
  }
}

export function createShutdownHandler(
  options: ShutdownOptions,
): () => Promise<void> {
  let closing: Promise<void> | undefined;
  return () => (closing ??= shutdown(options));
}
