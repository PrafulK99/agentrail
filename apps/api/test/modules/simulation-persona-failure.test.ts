import type {
  SimulationRunEnding,
  SimulationRunKind,
} from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import {
  PERSONA_COULD_NOT_ANSWER,
  reconcilePersonaFailure,
} from '../../src/modules/simulations/persona-failure.js';

/**
 * The decision that makes a readiness gate's run whose simulated user could
 * not answer ours rather than the workflow's, table-driven because it is one
 * rule over a closed set. The report's wiring and judging's skip are proven
 * against PostgreSQL in `simulation-persona-failures.integration.test.ts`.
 *
 * Fails if someone lets a gate run whose persona failed keep the agent's
 * ending (a known-good run read as "stopped at step 1"), rewrites
 * `could_not_start` or the runner's own `interrupted`, or replaces a
 * scenario run's, which is kept finished.
 */
describe("the simulated user's failure decides the ending", () => {
  const failedAt = new Date('2026-11-19T10:16:58.000Z');

  it.each([
    ['gate', 'finished', failedAt, 'interrupted', PERSONA_COULD_NOT_ANSWER],
    ['gate', 'agent_failed', failedAt, 'interrupted', PERSONA_COULD_NOT_ANSWER],
    [
      'gate',
      'time_limit_reached',
      failedAt,
      'interrupted',
      PERSONA_COULD_NOT_ANSWER,
    ],
    ['gate', 'could_not_start', failedAt, 'could_not_start', 'its own cause'],
    ['gate', 'interrupted', failedAt, 'interrupted', 'its own cause'],
    ['gate', 'finished', null, 'finished', 'its own cause'],
    ['scenario', 'finished', failedAt, 'finished', 'its own cause'],
  ] as const satisfies ReadonlyArray<
    readonly [
      SimulationRunKind,
      SimulationRunEnding,
      Date | null,
      SimulationRunEnding,
      string,
    ]
  >)(
    'a %s run that ended %s, persona failed at %s: %s',
    (runKind, ending, personaFailedAt, kept, cause) => {
      expect(
        reconcilePersonaFailure({
          ending,
          cause: 'its own cause',
          runKind,
          personaFailedAt,
        }),
      ).toEqual({ ending: kept, cause, changed: kept !== ending });
    },
  );
});
