import { describe, expect, it } from 'vitest';

import { agentModelCosts } from '../../../src/modules/brand-vaults/attempts/agent-model-costs.js';

describe("an attempt agent's cost per model", () => {
  // Fails if someone names a model by its key instead of its canonical name,
  // or keeps two keys of one model apart: the spend keeps one row a model,
  // so the second key's cost would be dropped.
  it('sums every key under its canonical model', () => {
    expect(
      agentModelCosts({
        'claude-opus-5-5': {
          costUSD: 0.2165344,
          canonicalModel: 'claude-opus-5-5',
        },
        'claude-opus-5-5[1m]': {
          costUSD: 0.25,
          canonicalModel: 'claude-opus-5-5',
        },
        'claude-haiku-5-5': { costUSD: 0.004736625 },
      }),
    ).toEqual([
      { model: 'claude-opus-5-5', costUsd: 0.2165344 + 0.25 },
      { model: 'claude-haiku-5-5', costUsd: 0.004736625 },
    ]);
  });
});
