/**
 * What a Cloud attempt runs under. The two caps are API configuration, read at start and at
 * claim; the rest are this design's constants.
 */

/** The setup cap. */
export interface SdkSetupCaps {
  /** Attempts running at once in a workspace; one more waits `queued`. */
  readonly runningPerWorkspace: number;
  /** Cloud attempts an organization may start per UTC day; a start past it starts nothing. */
  readonly attemptsPerDay: number;
}

/** The product doc's numbers: `SDK_SETUP_RUNNING_PER_WORKSPACE` and `SDK_SETUP_ATTEMPTS_PER_DAY` default to them. */
export const SDK_SETUP_CAPS: SdkSetupCaps = {
  runningPerWorkspace: 5,
  attemptsPerDay: 20,
};

/** The setup container's limit; the run token outlives it by its margin. */
export const SDK_SETUP_TIME_BUDGET_SECONDS = 15 * 60;

/**
 * How long a claim or heartbeat holds an attempt. The runner beats every
 * 30 seconds, so three beats can be missed before the sweep, which
 * looks every five minutes, ends the attempt `lease_expired`.
 */
export const SDK_SETUP_LEASE_SECONDS = 90;

/** The catalogue agent a setup container runs, its provider, and the model it is given, as #514 ran it (`d67be476d`). */
export const SDK_SETUP_AGENT = 'claude-code';
export const SDK_SETUP_PROVIDER = 'anthropic';
export const SDK_SETUP_MODEL = 'claude-sonnet-5-5';

/** 00:00 UTC of `at`'s day: the day's cap counts attempts created since. */
export function startOfUtcDay(at: Date): Date {
  return new Date(
    Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()),
  );
}
