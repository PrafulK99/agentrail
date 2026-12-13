import { telemetryForProcess } from '@agentrail/telemetry';
import type { Logger } from 'pino';

import { randomUUID } from 'node:crypto';
import type { RunnerConfig } from '../config.js';
/**
 * Minted once per process, here, because this module loads before the daemon starts and every report, the first included, names the process. A boot id
 * makes a restarted process distinguishable from its predecessor in
 * `simulation_executions.runner_id`, which is how an operator tells "the same
 * host tried twice" from "two hosts tried once".
 */
const bootId = randomUUID();

/** This process, as it is recorded on every attempt and every report. */
export function runnerIdFor(config: Pick<RunnerConfig, 'AGENTRAIL_RUNNER_ID'>) {
  return `${config.AGENTRAIL_RUNNER_ID}/${bootId}`;
}

/** The fields of a log line that name the work a failure belongs to. */
export interface FailureFields {
  readonly runId?: unknown;
  readonly executionId?: unknown;
  readonly preparationId?: unknown;
  readonly container?: unknown;
}

/**
 * Reports a failure with the ids its log line carries: the run as Sentry's
 * `simulation_run_id`, and the attempt, the preparation and the container as
 * tags of their own, so each finds every report of its work.
 */
export function reportRunnerFailure(
  error: unknown,
  fields: FailureFields,
): void {
  const tags: Record<string, string> = {};
  for (const [field, tag] of [
    ['executionId', 'execution_id'],
    ['preparationId', 'preparation_id'],
    ['container', 'container'],
  ] as const) {
    const value = fields[field];
    if (typeof value === 'string') tags[tag] = value;
  }
  telemetryForProcess().report(
    error,
    typeof fields.runId === 'string' ? { simulationRunId: fields.runId } : {},
    { tags },
  );
}

/**
 * Faults with no run to belong to.
 *
 * A process-fatal condition is logged at `fatal` and reported, in that order:
 * the log reaches the host's own output whether or not telemetry is
 * configured or reachable, and reporting must never be the only record of a
 * host that stopped.
 */
export function reportProcessFailure(
  logger: Logger,
  operation:
    'configuration' | 'startup' | 'uncaught-exception' | 'unhandled-rejection',
  error: unknown,
): void {
  logger.fatal({ operation, err: error }, `${operation} failed`);
  try {
    telemetryForProcess().report(error, {}, { tags: { operation } });
    // eslint-disable-next-line argus/no-swallowed-errors, argus/no-unexamined-catch -- best-effort: reporting to Sentry; the fatal log above is the record, and a throw here would skip stopping containers on exit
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
