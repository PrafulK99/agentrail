import { telemetryForProcess } from '@agentrail/telemetry';
import type { Logger } from 'pino';

/**
 * A process-fatal condition is logged at `fatal` and reported, in that
 * order: the log reaches the task's own output whether or not Sentry is
 * reachable, and reporting must never be the only record of a gateway that
 * stopped.
 */
export function reportProcessFailure(
  logger: Logger,
  operation:
    'listen' | 'startup' | 'uncaught-exception' | 'unhandled-rejection',
  error: unknown,
): void {
  logger.fatal({ operation, err: error }, `${operation} failed`);
  try {
    telemetryForProcess().report(error, {}, { tags: { operation } });
    // eslint-disable-next-line argus/no-swallowed-errors, argus/no-unexamined-catch -- best-effort: reporting to Sentry; the fatal log above is the record, and a throw here would skip the exit that follows
  } catch {
    // Reporting a failure must never become a second failure.
  }
}

/** Gives queued events a bounded chance to leave before the process does. */
export async function drainTelemetry(timeoutMs: number): Promise<void> {
  try {
    await telemetryForProcess().flush(timeoutMs);
    // eslint-disable-next-line argus/no-swallowed-errors, argus/no-unexamined-catch -- best-effort: flushing reports; every caller exits next, and an unsent report cannot change how the process ends
  } catch {
    // A report that could not be sent does not change how this process ends.
  }
}
