import { randomUUID } from 'node:crypto';

import type { WorkIds } from '@agentrail/telemetry';

import { currentCorrelation } from './correlation.js';

/**
 * What a report says about the request it came from, plus the ids of the
 * work it belongs to. A report made while serving a request or running a job
 * takes the current work's ids without being given them (`correlation.ts`);
 * a report made outside that work -- the failed-job reporter, which Inngest
 * calls after the run -- passes them.
 */
export interface TelemetryContext extends WorkIds {
  readonly method?: string;
  readonly route?: string;
  readonly statusCode?: number;
}

/** A job that runs on a schedule, and the Sentry monitor expecting it. */
export interface ScheduledJob {
  readonly monitor: string;
  readonly crontab: string;
  /**
   * Minutes a run may stay in progress before Sentry counts it timed out;
   * Sentry's own default when absent.
   */
  readonly maxRuntimeMinutes?: number;
}

export interface Telemetry {
  captureException(
    error: unknown,
    context: TelemetryContext,
  ): void | Promise<void>;
  /**
   * Tells Sentry a run of the job started, and returns the check-in its end
   * closes. Sent from the run's first step, so Inngest keeps the id across
   * the run's replays: a run that never starts raises a missed check-in, and
   * one that starts but never ends -- it failed, or ran past its maximum --
   * a timeout, however long it waited for its turn or retried a step.
   */
  startCheckIn(job: ScheduledJob): string;
  /** Tells Sentry the run `startCheckIn` began finished. */
  checkIn(job: ScheduledJob, checkInId: string): void;
  flush(timeoutMs: number): Promise<boolean>;
}

export function createNoopTelemetry(): Telemetry {
  return {
    captureException: () => undefined,
    startCheckIn: () => randomUUID(),
    checkIn: () => undefined,
    flush: () => Promise.resolve(true),
  };
}

export function reportException(
  telemetry: Telemetry,
  error: unknown,
  context: TelemetryContext = {},
): void {
  try {
    // The current request's or job's ids, then what the caller says.
    const report = { ...currentCorrelation(), ...context };
    // eslint-disable-next-line argus/no-swallowed-errors, argus/no-unexamined-catch -- best-effort: sending an error report; a report that fails must never change the request or process outcome
    void Promise.resolve(telemetry.captureException(error, report)).catch(
      () => undefined,
    );
    // eslint-disable-next-line argus/no-swallowed-errors, argus/no-unexamined-catch -- best-effort: sending an error report; a report that fails must never change the request or process outcome
  } catch {
    // Telemetry is never allowed to affect the request outcome.
  }
}
