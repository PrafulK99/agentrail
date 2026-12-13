import {
  SAVED_SIGN_IN_STALE,
  type SimulationProviderRefusalReason,
  type SimulationRunEnding,
} from '@agentrail/contracts';

import { InvariantViolationError } from '../../errors/index.js';
import { isCapacityRefusal, lastsUntilTopUp } from './provider-refusal.js';

const MAX_STALE_SIGN_IN_ATTEMPTS = 5;

/**
 * Capacity-caused interruptions (`rate_limit`, `overload`) have their own
 * budget, separate from the ordinary 3-attempt failure budget, with
 * exponential backoff between retries. Twelve attempts (11 deferred retries
 * totaling ~2–4 hours of backoff plus gateway holds) ride out multi-hour TPM
 * spikes while guaranteeing a permanently broken deployment eventually ends.
 */
export const MAX_CAPACITY_REFUSAL_ATTEMPTS = 12;
export const CAPACITY_RETRY_BASE_MS = 60_000;
export const CAPACITY_RETRY_MAX_MS = 30 * 60_000;

/**
 * Earliest time a run interrupted by provider capacity (`rate_limit` or
 * `overload`) may be claimed again: the later of the provider's own retry
 * deadline (`providerRetryAt`) and an exponential backoff with equal jitter
 * over `[ceiling / 2, ceiling]`, where `ceiling` starts at 1 minute and
 * doubles per capacity interruption up to 30 minutes. Jitter applies only to
 * the backoff branch so `providerRetryAt` is never shortened.
 */
export function capacityRetryNotBefore(input: {
  readonly capacityRefusalAttempts: number;
  readonly providerRetryAt: Date | null;
  readonly now: Date;
  readonly random?: (() => number) | undefined;
}): Date {
  const count = Math.max(1, input.capacityRefusalAttempts);
  const ceilingMs = Math.min(
    CAPACITY_RETRY_MAX_MS,
    CAPACITY_RETRY_BASE_MS * 2 ** (count - 1),
  );
  const random = input.random ?? Math.random;
  const backoffMs = Math.ceil(ceilingMs / 2 + random() * (ceilingMs / 2));
  const backoffDeadline = input.now.getTime() + backoffMs;
  const providerDeadline =
    input.providerRetryAt?.getTime() ?? Number.NEGATIVE_INFINITY;
  return new Date(Math.max(providerDeadline, backoffDeadline));
}

/**
 * What an attempt's ending means for the run it belongs to.
 *
 * Pure policy over the attempt's ending and retry budgets. Runner reports,
 * lease sweeps, assignment failures and delayed provider refusals all use
 * this decision so the same failure has the same disposition.
 *
 * Three of the five endings are results and are never retried. The agent ran
 * and the run has an answer, even when the answer is that the agent failed:
 *  says "finished" means the agent ended by itself, whatever it
 * produced, and whether the work was any good is a judging question.
 *
 * The other two describe something that happened to the run rather than
 * something the run did, so they are attempted again. We cannot tell a
 * transient cause from a permanent one -- a source host that is briefly down
 * and a repository that does not exist produce the same refusal, and reading
 * git's words to guess which is exactly the interpreting the runner is
 * forbidden to do. So the attempt is repeated blind, a bounded number of
 * times, and then the run ends carrying the last attempt's own cause.
 * Stale saved sign-in attempts have their own budget. A recently saved
 * sign-in that already failed ends the run without another renewal.
 *
 * The bound is what stops a run that can never succeed from living forever.
 * Without it a repository that cannot be cloned fails in about three seconds,
 * returns to the queue keeping its original `created_at`, and -- because work
 * is handed out oldest first -- is claimed ahead of every real run, on every
 * host, indefinitely.
 */
export type RunDisposition =
  | {
      readonly kind: 'ended';
      readonly ending: SimulationRunEnding;
      /** The attempt's own cause, copied. Never mapped, never invented. */
      readonly cause: string;
    }
  | {
      readonly kind: 'requeued';
      /** Earliest time the run may be claimed again; null means immediately. */
      readonly retryNotBefore: Date | null;
    };

export interface AttemptOutcome {
  readonly ending: SimulationRunEnding;
  readonly cause: string;
  /** 1-based, and unique per run by the schema's own unique constraint. */
  readonly attempt: number;
  readonly maxAttempts: number;
  /** Stale sign-in failures on this run, including this attempt if stale. */
  readonly staleSignInAttempts: number;
  readonly staleSignInRenewalBlocked: boolean;
  /**
   * Capacity-refusal interruptions (`rate_limit`, `overload`) on this run,
   * including this attempt if capacity-interrupted.
   */
  readonly capacityRefusalAttempts: number;
  /**
   * Why the AI model provider refused the attempt's calls, when a refusal
   * bears on how it ended; null otherwise. A credit or quota refusal ends the
   * run: another attempt cannot succeed until someone tops up.
   */
  readonly providerRefusal: SimulationProviderRefusalReason | null;
  /**
   * Earliest retry time reported by the gateway for a bearing capacity
   * refusal; null when none was supplied or no refusal bears.
   */
  readonly providerRetryAt: Date | null;
  /** Current clock time, used to compute deferred retry deadlines. */
  readonly now: Date;
  /** Optional RNG in [0, 1) for deterministic jitter in tests. */
  readonly random?: (() => number) | undefined;
}

function retryableDisposition(
  outcome: AttemptOutcome,
  ended: RunDisposition,
): RunDisposition {
  if (
    outcome.providerRefusal !== null &&
    lastsUntilTopUp(outcome.providerRefusal)
  ) {
    return ended;
  }
  if (
    outcome.ending === 'interrupted' &&
    outcome.providerRefusal !== null &&
    isCapacityRefusal(outcome.providerRefusal)
  ) {
    if (outcome.capacityRefusalAttempts >= MAX_CAPACITY_REFUSAL_ATTEMPTS) {
      return ended;
    }
    return {
      kind: 'requeued',
      retryNotBefore: capacityRetryNotBefore({
        capacityRefusalAttempts: outcome.capacityRefusalAttempts,
        providerRetryAt: outcome.providerRetryAt,
        now: outcome.now,
        random: outcome.random,
      }),
    };
  }
  if (
    outcome.ending === 'could_not_start' &&
    outcome.cause === SAVED_SIGN_IN_STALE
  ) {
    if (outcome.staleSignInRenewalBlocked) return ended;
    return outcome.staleSignInAttempts < MAX_STALE_SIGN_IN_ATTEMPTS
      ? { kind: 'requeued', retryNotBefore: null }
      : ended;
  }
  const ordinaryAttempts =
    outcome.attempt -
    outcome.staleSignInAttempts -
    outcome.capacityRefusalAttempts;
  return ordinaryAttempts < outcome.maxAttempts
    ? { kind: 'requeued', retryNotBefore: null }
    : ended;
}

export function decideRunDisposition(outcome: AttemptOutcome): RunDisposition {
  const ended: RunDisposition = {
    kind: 'ended',
    ending: outcome.ending,
    cause: outcome.cause,
  };

  switch (outcome.ending) {
    case 'finished':
    case 'agent_failed':
    case 'time_limit_reached':
      return ended;
    case 'could_not_start':
    case 'interrupted':
      // A run whose environment or runner is lost after the agent
      // started is retried the same way a startup failure is, and both retries
      // belong to the same run rather than producing a second sample.
      return retryableDisposition(outcome, ended);
    case 'cancelled':
      // Set only on a queued run by its test's cancel, never reported by an
      // attempt.
      throw new InvariantViolationError('an attempt never ends cancelled');
  }
}
