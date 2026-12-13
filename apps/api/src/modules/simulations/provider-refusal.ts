import {
  simulationProviderRefusalSchema,
  type SimulationProviderRefusalReason,
  type SimulationRunEnding,
} from '@agentrail/contracts';

/**
 * A run the AI model provider refused is ours, not the customer's.
 *
 * PURE: an attempt's ending and the refusal standing on it in, the ending it
 * keeps out. No database, no clock. One function decides it at both moments
 * it can be decided -- when the runner reports the ending, and when the
 * gateway's refusal arrives after the attempt already closed -- so a run
 * does not end differently depending on which of the two arrived first.
 *
 * An agent whose calls were refused fails, runs out of time, or gives up and
 * exits 0; each would otherwise be read as the agent's own result, judged,
 * and counted in the customer's rates. While a refusal stands -- no call
 * completed after it -- those three become `interrupted`, which is retried
 * and never counted. `could_not_start` and `interrupted` already say the run
 * was not the agent's and are kept.
 */

export const PROVIDER_RATE_LIMITED =
  'This run stopped because the AI model provider refused its requests (rate limit). Run it again, and contact support if it continues.';
export const PROVIDER_CREDIT_RAN_OUT =
  "This run stopped because the AI model provider refused its requests (the provider's credit or quota ran out). Run it again, and contact support if it continues.";

/** The latest refusal stored on an attempt, while no call completed after it. */
export interface StandingRefusal {
  /** The gateway's time for the refusal. */
  readonly at: Date;
  readonly reason: SimulationProviderRefusalReason;
  /** Earliest time to try again, when the gateway supplied one. */
  readonly retryAt?: Date | undefined;
}

const storedRefusalSchema = simulationProviderRefusalSchema.pick({
  provider: true,
  status: true,
  reason: true,
  retryAt: true,
});

/** What `provider_refusal` holds: the refusal's provider, status, reason and optional retry time. */
export function storedRefusal(refusal: {
  readonly provider: string;
  readonly status: number;
  readonly reason: SimulationProviderRefusalReason;
  readonly retryAt?: string | undefined;
}): string {
  const { provider, status, reason, retryAt } = refusal;
  return JSON.stringify({
    provider,
    status,
    reason,
    ...(retryAt === undefined ? {} : { retryAt }),
  });
}

/**
 * The refusal standing on an attempt's row, or null: the latest refusal,
 * while it is later than the latest answer the provider completed. An answer
 * that began after the refusal shows the agent got past it.
 */
export function standingRefusalOf(row: {
  readonly provider_refused_at: Date | null;
  readonly provider_refusal: unknown;
  readonly provider_answered_at: Date | null;
}): StandingRefusal | null {
  if (row.provider_refused_at === null) return null;
  if (
    row.provider_answered_at !== null &&
    row.provider_refused_at.getTime() <= row.provider_answered_at.getTime()
  ) {
    return null;
  }
  const { reason, retryAt } = storedRefusalSchema.parse(row.provider_refusal);
  return {
    at: row.provider_refused_at,
    reason,
    ...(retryAt === undefined ? {} : { retryAt: new Date(retryAt) }),
  };
}

export interface RefusalReconciliation {
  readonly ending: SimulationRunEnding;
  readonly cause: string;
  /** Whether the refusal replaced the attempt's own ending. */
  readonly changed: boolean;
  /**
   * The reason of a refusal that bears on the attempt, for the run's
   * disposition: a credit or quota refusal is not attempted again, while
   * capacity refusals defer and retry outside the ordinary failure budget.
   */
  readonly refusal: SimulationProviderRefusalReason | null;
  /** Provider's (or gateway fallback's) suggested retry time, when one bears. */
  readonly retryAt: Date | null;
}

const REPLACED_ENDINGS: ReadonlySet<SimulationRunEnding> = new Set([
  'finished',
  'agent_failed',
  'time_limit_reached',
]);

const PROVIDER_REFUSAL_CAUSES: ReadonlySet<string> = new Set([
  PROVIDER_RATE_LIMITED,
  PROVIDER_CREDIT_RAN_OUT,
]);

export function reconcileProviderRefusal(input: {
  readonly ending: SimulationRunEnding;
  readonly cause: string;
  readonly endedAt: Date;
  readonly refusal: StandingRefusal | null;
}): RefusalReconciliation {
  // A refusal after the attempt ended had no part in how it ended.
  const bears =
    input.refusal !== null &&
    input.refusal.at.getTime() <= input.endedAt.getTime()
      ? input.refusal
      : null;
  if (bears === null) {
    return {
      ending: input.ending,
      cause: input.cause,
      changed: false,
      refusal: null,
      retryAt: null,
    };
  }
  const refusalCause = lastsUntilTopUp(bears.reason)
    ? PROVIDER_CREDIT_RAN_OUT
    : PROVIDER_RATE_LIMITED;
  const replacesAgentEnding = REPLACED_ENDINGS.has(input.ending);
  const replacesProviderCause =
    input.ending === 'interrupted' &&
    PROVIDER_REFUSAL_CAUSES.has(input.cause) &&
    input.cause !== refusalCause;
  if (!replacesAgentEnding && !replacesProviderCause) {
    return {
      ending: input.ending,
      cause: input.cause,
      changed: false,
      refusal: bears.reason,
      retryAt: bears.retryAt ?? null,
    };
  }
  return {
    ending: 'interrupted',
    cause: refusalCause,
    changed: true,
    refusal: bears.reason,
    retryAt: bears.retryAt ?? null,
  };
}

/** Credit and quota refusals last until someone tops up or raises them. */
export function lastsUntilTopUp(
  reason: SimulationProviderRefusalReason,
): boolean {
  return reason === 'credit' || reason === 'quota';
}

/** Rate limit and overload refusals pass once provider capacity recovers. */
export function isCapacityRefusal(
  reason: SimulationProviderRefusalReason,
): boolean {
  return reason === 'rate_limit' || reason === 'overload';
}
