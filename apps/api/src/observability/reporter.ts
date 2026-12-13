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
}

export interface Telemetry {
  captureException(
    error: unknown,
    context: TelemetryContext,
  ): void | Promise<void>;
  /** Tells Sentry the job ran; a check-in that stops arriving raises an alert. */
  checkIn(job: ScheduledJob): void;
  flush(timeoutMs: number): Promise<boolean>;
}

export function createNoopTelemetry(): Telemetry {
  return {
    captureException: () => undefined,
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
