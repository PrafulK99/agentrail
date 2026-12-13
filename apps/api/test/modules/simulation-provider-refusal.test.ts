import type { SimulationRunEnding } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import {
  PROVIDER_CREDIT_RAN_OUT,
  PROVIDER_RATE_LIMITED,
  reconcileProviderRefusal,
  type StandingRefusal,
} from '../../src/modules/simulations/provider-refusal.js';

/**
 * The decision that makes a run the AI model provider refused ours rather
 * than the agent's, table-driven because it is one rule over a closed set.
 * It runs both when the runner reports and when a refusal arrives after the
 * attempt closed; the wiring at each moment is proven against PostgreSQL in
 * `simulation-provider-refusals.integration.test.ts`.
 *
 * Fails if someone lets a refused run keep the agent's ending (it is judged
 * and counted against the customer), rewrites `could_not_start` or the
 * runner's own `interrupted`, counts a refusal from after the attempt ended,
 * or gives a credit refusal the rate-limit sentence.
 */
describe('a refusal by the AI model provider decides the ending', () => {
  const endedAt = new Date('2026-11-14T02:30:00.000Z');
  const before = (reason: StandingRefusal['reason']): StandingRefusal => ({
    at: new Date('2026-11-14T02:29:00.000Z'),
    reason,
  });
  const after: StandingRefusal = {
    at: new Date('2026-11-14T02:30:01.000Z'),
    reason: 'rate_limit',
  };

  const cases: ReadonlyArray<
    readonly [
      string,
      SimulationRunEnding,
      StandingRefusal | null,
      { ending: SimulationRunEnding; cause: string },
    ]
  > = [
    [
      'agent_failed, rate limited',
      'agent_failed',
      before('rate_limit'),
      { ending: 'interrupted', cause: PROVIDER_RATE_LIMITED },
    ],
    [
      'time_limit_reached, overloaded',
      'time_limit_reached',
      before('overload'),
      { ending: 'interrupted', cause: PROVIDER_RATE_LIMITED },
    ],
    [
      'finished, out of credit',
      'finished',
      before('credit'),
      { ending: 'interrupted', cause: PROVIDER_CREDIT_RAN_OUT },
    ],
    [
      'agent_failed, over quota',
      'agent_failed',
      before('quota'),
      { ending: 'interrupted', cause: PROVIDER_CREDIT_RAN_OUT },
    ],
    [
      'agent_failed, no refusal standing',
      'agent_failed',
      null,
      { ending: 'agent_failed', cause: 'own' },
    ],
    [
      'agent_failed, refused after it ended',
      'agent_failed',
      after,
      { ending: 'agent_failed', cause: 'own' },
    ],
    [
      'could_not_start, refused',
      'could_not_start',
      before('credit'),
      { ending: 'could_not_start', cause: 'own' },
    ],
    [
      'interrupted, refused',
      'interrupted',
      before('rate_limit'),
      { ending: 'interrupted', cause: 'own' },
    ],
  ];

  it.each(cases)('%s', (_name, ending, refusal, expected) => {
    const decided = reconcileProviderRefusal({
      ending,
      cause: 'own',
      endedAt,
      refusal,
    });
    expect({ ending: decided.ending, cause: decided.cause }).toEqual(expected);
  });

  // Fails if a newer provider refusal fails to update a provider-derived
  // `interrupted` cause (e.g. rate_limit -> credit), or overwrites an
  // independently reported non-provider interruption cause.
  it.each([
    [
      'rate-limit cause updated by newer credit refusal',
      PROVIDER_RATE_LIMITED,
      before('credit'),
      {
        ending: 'interrupted' as const,
        cause: PROVIDER_CREDIT_RAN_OUT,
        changed: true,
      },
    ],
    [
      'rate-limit cause updated by newer quota refusal',
      PROVIDER_RATE_LIMITED,
      before('quota'),
      {
        ending: 'interrupted' as const,
        cause: PROVIDER_CREDIT_RAN_OUT,
        changed: true,
      },
    ],
    [
      'credit cause updated by newer rate-limit refusal',
      PROVIDER_CREDIT_RAN_OUT,
      before('rate_limit'),
      {
        ending: 'interrupted' as const,
        cause: PROVIDER_RATE_LIMITED,
        changed: true,
      },
    ],
    [
      'non-provider interrupted cause preserved on credit refusal',
      'container exited unexpectedly',
      before('credit'),
      {
        ending: 'interrupted' as const,
        cause: 'container exited unexpectedly',
        changed: false,
      },
    ],
  ])('%s', (_name, cause, refusal, expected) => {
    const decided = reconcileProviderRefusal({
      ending: 'interrupted',
      cause,
      endedAt,
      refusal,
    });
    expect({
      ending: decided.ending,
      cause: decided.cause,
      changed: decided.changed,
    }).toEqual(expected);
  });
});
