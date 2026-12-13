import { z } from 'zod';

/** Timers wait outside the workspace singleton until the pass is due. */
export const JOURNEY_ALERTS_PASS_DUE = 'journey-alerts/pass.due';
export const JOURNEY_ALERTS_PASS_REQUESTED = 'journey-alerts/pass.requested';
/**
 * The stops one pass stored for the first time: one first alert listing
 * each (decision 7).
 */
export const JOURNEY_ALERTS_STOPS_FIRST_SEEN =
  'journey-alerts/stops.first-seen';
/**
 * The stops a workspace's first pass stored: agents already stopped there
 * before alerts watched, so one message lists them instead of a first alert
 * each.
 */
export const JOURNEY_ALERTS_STOPS_ALREADY_SEEN =
  'journey-alerts/stops.already-seen';
/** One workspace's daily summary, asked for by the 10:00 Pacific cron. */
export const JOURNEY_ALERTS_SUMMARY_REQUESTED =
  'journey-alerts/summary.requested';

const scope = { orgId: z.uuid(), workspaceId: z.uuid() };

export const journeyAlertsPassRequestedSchema = z
  .object({ schemaVersion: z.literal(1), ...scope })
  .strict();
export const journeyAlertsPassDueSchema = journeyAlertsPassRequestedSchema;
export type JourneyAlertsPassRequested = z.infer<
  typeof journeyAlertsPassRequestedSchema
>;

export function duePassEventOf(
  scope: Omit<JourneyAlertsPassRequested, 'schemaVersion'>,
  dueAt: Date,
) {
  const ts = dueAt.getTime();
  return {
    id: `journey-alerts-due-${scope.workspaceId}-${String(ts)}`,
    ts,
    name: JOURNEY_ALERTS_PASS_DUE,
    data: { schemaVersion: 1, ...scope } satisfies JourneyAlertsPassRequested,
  };
}

export const journeyAlertsStopsFirstSeenSchema = z
  .object({
    schemaVersion: z.literal(1),
    ...scope,
    stopIds: z.array(z.uuid()).min(1),
  })
  .strict();
export type JourneyAlertsStopsFirstSeen = z.infer<
  typeof journeyAlertsStopsFirstSeenSchema
>;

export const journeyAlertsStopsAlreadySeenSchema = z
  .object({
    schemaVersion: z.literal(1),
    ...scope,
    stopIds: z.array(z.uuid()).min(1),
  })
  .strict();
export type JourneyAlertsStopsAlreadySeen = z.infer<
  typeof journeyAlertsStopsAlreadySeenSchema
>;

export const journeyAlertsSummaryRequestedSchema = z
  .object({
    schemaVersion: z.literal(1),
    ...scope,
    /** The run's end: the summary covers the 24 hours before it. */
    at: z.iso.datetime({ offset: true }),
  })
  .strict();
export type JourneyAlertsSummaryRequested = z.infer<
  typeof journeyAlertsSummaryRequestedSchema
>;
