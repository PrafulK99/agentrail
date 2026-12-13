const DAY_MS = 24 * 60 * 60_000;
/** Revisions, coverage and runs are kept this long. */
const LINKING_HISTORY_DAYS = 90;
/** Journeys are kept this long (13 months, by the calendar). */
const JOURNEY_MONTHS = 13;

/**
 * Retention deletes the revisions and coverage of runs that finished before
 * this, and the runs themselves once nothing names them.
 */
export function linkingHistoryCutoff(at: Date): Date {
  return new Date(at.getTime() - LINKING_HISTORY_DAYS * DAY_MS);
}

/** Retention deletes journeys that last received before this. */
export function journeyCutoff(at: Date): Date {
  const cutoff = new Date(at.getTime());
  cutoff.setUTCMonth(cutoff.getUTCMonth() - JOURNEY_MONTHS);
  return cutoff;
}
