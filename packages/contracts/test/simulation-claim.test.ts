import { describe, expect, it } from 'vitest';

import { simulationClaimResponseSchema } from '../src/index.js';

/**
 * The claim answer crosses two deployables on their own release cadences.
 * A control plane with no inspections to hand out leaves the key out, so a
 * runner's strict parse must still take an answer without it.
 */
describe('the runner claim answer', () => {
  it('parses an answer that carries no inspections', () => {
    const parsed = simulationClaimResponseSchema.parse({
      assignments: [],
      preparations: [],
      probes: [],
    });
    expect(parsed.inspections ?? []).toEqual([]);
  });
});
