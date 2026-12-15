import { internalEvents } from 'inngest';

/**
 * Inngest's own events that run a scheduled job: its cron tick, or a run
 * started by hand. A job that also has events of its own checks in to its
 * Sentry monitor only on these.
 */
export const SCHEDULE_RUNS: ReadonlySet<string> = new Set([
  internalEvents.ScheduledTimer,
  internalEvents.FunctionInvoked,
]);
