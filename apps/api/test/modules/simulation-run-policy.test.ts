import { SAVED_SIGN_IN_STALE } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import {
  CAPACITY_RETRY_BASE_MS,
  CAPACITY_RETRY_MAX_MS,
  capacityRetryNotBefore,
  decideRunDisposition,
  MAX_CAPACITY_REFUSAL_ATTEMPTS,
  type AttemptOutcome,
} from '../../src/modules/simulations/run-policy.js';

/**
 * The decision that closes or reopens a run, table-driven because it is one
 * rule over a closed set rather than several behaviours.
 *
 * What would make this fail in production: a run that can never succeed
 * retrying forever, a run that already has an answer being run a second time
 * and charged for it, provider capacity spikes burning the ordinary 3-attempt
 * budget, jitter shortening a provider's explicit retry deadline, or an
 * exhausted run ending with a cause we composed instead of the one the attempt
 * reported.
 */
describe('deciding what an attempt means for its run', () => {
  const NOW = new Date('2026-11-30T12:00:00.000Z');
  const outcome = (over: Partial<AttemptOutcome> = {}): AttemptOutcome => ({
    ending: 'finished',
    cause: 'agent exited 0',
    attempt: 1,
    maxAttempts: 3,
    staleSignInAttempts: 0,
    staleSignInRenewalBlocked: false,
    capacityRefusalAttempts: 0,
    providerRefusal: null,
    providerRetryAt: null,
    now: NOW,
    random: () => 0.5,
    ...over,
  });

  const cases: ReadonlyArray<
    readonly [AttemptOutcome['ending'], number, RunDispositionKind]
  > = [
    // An answer, whatever the answer is. Never attempted again.
    ['finished', 1, 'ended'],
    ['agent_failed', 1, 'ended'],
    ['time_limit_reached', 1, 'ended'],
    // Something that happened TO the run. Attempted again, up to the bound.
    ['could_not_start', 1, 'requeued'],
    ['could_not_start', 2, 'requeued'],
    ['could_not_start', 3, 'ended'],
    ['interrupted', 1, 'requeued'],
    ['interrupted', 2, 'requeued'],
    ['interrupted', 3, 'ended'],
  ];
  type RunDispositionKind = 'ended' | 'requeued';

  // A run the AI model provider refused for credit or quota is not attempted
  // again: no attempt can succeed until someone tops up. A rate limit or an
  // overload defers and retries outside the ordinary failure budget.
  const refused: ReadonlyArray<
    readonly [
      AttemptOutcome['ending'],
      NonNullable<AttemptOutcome['providerRefusal']>,
      RunDispositionKind,
    ]
  > = [
    ['interrupted', 'rate_limit', 'requeued'],
    ['interrupted', 'overload', 'requeued'],
    ['interrupted', 'credit', 'ended'],
    ['interrupted', 'quota', 'ended'],
  ];

  /**
   * Every ending carries its real cause, in the words of whatever
   * ended it. A cause composed here -- a limit named for a condition that was
   * not one -- would send people debugging the wrong thing, so an ended run,
   * exhausted retries included, carries its attempt's own ending and cause.
   */
  it.each(cases)('%s on attempt %i is %s', (ending, attempt, expected) => {
    const cause = `${ending}: the attempt's own words`;
    expect(decideRunDisposition(outcome({ ending, attempt, cause }))).toEqual(
      expected === 'ended'
        ? { kind: 'ended', ending, cause }
        : { kind: 'requeued', retryNotBefore: null },
    );
  });

  it.each(refused)(
    '%s refused for %s on attempt 1 is %s',
    (ending, providerRefusal, expected) => {
      const cause = 'the provider refused it';
      const decided = decideRunDisposition(
        outcome({
          ending,
          providerRefusal,
          capacityRefusalAttempts:
            providerRefusal === 'rate_limit' || providerRefusal === 'overload'
              ? 1
              : 0,
          cause,
        }),
      );
      if (expected === 'ended') {
        expect(decided).toEqual({ kind: 'ended', ending, cause });
      } else {
        expect(decided.kind).toBe('requeued');
        if (decided.kind === 'requeued') {
          expect(decided.retryNotBefore?.getTime()).toBeGreaterThan(
            NOW.getTime(),
          );
        }
      }
    },
  );

  // Fails if someone charges capacity refusals (`rate_limit`, `overload`)
  // against the ordinary 3-attempt failure budget or removes the capacity cap.
  it('excludes capacity interruptions from the ordinary 3-attempt budget and enforces the capacity cap', () => {
    for (let count = 1; count < MAX_CAPACITY_REFUSAL_ATTEMPTS; count += 1) {
      const decided = decideRunDisposition(
        outcome({
          ending: 'interrupted',
          cause: 'rate limited',
          attempt: count,
          maxAttempts: 3,
          capacityRefusalAttempts: count,
          providerRefusal: count % 2 === 0 ? 'overload' : 'rate_limit',
        }),
      );
      expect(decided.kind).toBe('requeued');
      if (decided.kind === 'requeued') {
        expect(decided.retryNotBefore?.getTime()).toBeGreaterThan(
          NOW.getTime(),
        );
      }
    }

    expect(
      decideRunDisposition(
        outcome({
          ending: 'interrupted',
          cause: 'rate limited',
          attempt: MAX_CAPACITY_REFUSAL_ATTEMPTS,
          maxAttempts: 3,
          capacityRefusalAttempts: MAX_CAPACITY_REFUSAL_ATTEMPTS,
          providerRefusal: 'rate_limit',
        }),
      ),
    ).toEqual({
      kind: 'ended',
      ending: 'interrupted',
      cause: 'rate limited',
    });
  });

  // Fails if someone counts prior capacity interruptions against ordinary
  // failure attempts (`could_not_start` / non-refusal `interrupted`).
  it('gives the run three ordinary failure attempts after intervening capacity interruptions', () => {
    const ordinary = outcome({
      ending: 'could_not_start',
      cause: 'repository clone failed',
      attempt: 4,
      maxAttempts: 3,
      capacityRefusalAttempts: 3,
    });
    expect(decideRunDisposition(ordinary)).toEqual({
      kind: 'requeued',
      retryNotBefore: null,
    });
    expect(
      decideRunDisposition({ ...ordinary, ending: 'interrupted', attempt: 5 }),
    ).toEqual({ kind: 'requeued', retryNotBefore: null });
    expect(decideRunDisposition({ ...ordinary, attempt: 6 })).toEqual({
      kind: 'ended',
      ending: ordinary.ending,
      cause: ordinary.cause,
    });
  });

  // Fails if someone lets jitter shorten `providerRetryAt` or drops
  // exponential backoff growth / cap across repeated capacity interruptions.
  it('computes retry_not_before as max(providerRetryAt, jittered backoff) without shortening providerRetryAt', () => {
    const providerRetryAt = new Date(NOW.getTime() + 5 * 60_000);
    // Even at minimum jitter (`random = 0`), an explicit later providerRetryAt
    // is honored verbatim and never shortened.
    expect(
      capacityRetryNotBefore({
        capacityRefusalAttempts: 1,
        providerRetryAt,
        now: NOW,
        random: () => 0,
      }),
    ).toEqual(providerRetryAt);

    // Without a later provider hint, exponential backoff starts at 1m,
    // doubles per attempt, caps at 30m, and jitters across [ceiling/2, ceiling].
    const firstMin = capacityRetryNotBefore({
      capacityRefusalAttempts: 1,
      providerRetryAt: null,
      now: NOW,
      random: () => 0,
    });
    const firstMax = capacityRetryNotBefore({
      capacityRefusalAttempts: 1,
      providerRetryAt: new Date(NOW.getTime() + 1_000),
      now: NOW,
      random: () => 1,
    });
    expect(firstMin.getTime() - NOW.getTime()).toBe(CAPACITY_RETRY_BASE_MS / 2);
    expect(firstMax.getTime() - NOW.getTime()).toBe(CAPACITY_RETRY_BASE_MS);

    const thirdMax = capacityRetryNotBefore({
      capacityRefusalAttempts: 3,
      providerRetryAt: null,
      now: NOW,
      random: () => 1,
    });
    expect(thirdMax.getTime() - NOW.getTime()).toBe(CAPACITY_RETRY_BASE_MS * 4);

    const cappedMax = capacityRetryNotBefore({
      capacityRefusalAttempts: 10,
      providerRetryAt: null,
      now: NOW,
      random: () => 1,
    });
    expect(cappedMax.getTime() - NOW.getTime()).toBe(CAPACITY_RETRY_MAX_MS);
  });

  // Fails if someone uses the overall attempt number or normal ceiling for stale sign-in.
  it('counts stale sign-in against its own ceiling', () => {
    const stale = outcome({
      ending: 'could_not_start',
      cause: SAVED_SIGN_IN_STALE,
      attempt: 6,
      staleSignInAttempts: 4,
    });
    expect(decideRunDisposition(stale)).toEqual({
      kind: 'requeued',
      retryNotBefore: null,
    });
    expect(
      decideRunDisposition({ ...stale, attempt: 7, staleSignInAttempts: 5 }),
    ).toEqual({
      kind: 'ended',
      ending: 'could_not_start',
      cause: SAVED_SIGN_IN_STALE,
    });
  });

  // Fails if someone counts prior stale sign-in failures against normal attempts.
  it('gives the run three normal attempts after two stale sign-in failures', () => {
    const normal = outcome({
      ending: 'could_not_start',
      cause: 'repository clone failed',
      attempt: 3,
      staleSignInAttempts: 2,
    });
    expect(decideRunDisposition(normal)).toEqual({
      kind: 'requeued',
      retryNotBefore: null,
    });
    expect(
      decideRunDisposition({ ...normal, ending: 'interrupted', attempt: 4 }),
    ).toEqual({ kind: 'requeued', retryNotBefore: null });
    expect(decideRunDisposition({ ...normal, attempt: 5 })).toEqual({
      kind: 'ended',
      ending: normal.ending,
      cause: normal.cause,
    });
  });

  // Fails if someone requeues even after the renewal circuit breaker trips.
  it('ends a blocked stale sign-in on the first attempt', () => {
    expect(
      decideRunDisposition(
        outcome({
          ending: 'could_not_start',
          cause: SAVED_SIGN_IN_STALE,
          staleSignInAttempts: 1,
          staleSignInRenewalBlocked: true,
        }),
      ),
    ).toEqual({
      kind: 'ended',
      ending: 'could_not_start',
      cause: SAVED_SIGN_IN_STALE,
    });
  });
});
