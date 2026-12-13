import { describe, expect, it } from 'vitest';

import {
  modelPriceOf,
  type ModelPrice,
} from '../../src/adapters/models-dev/model-prices.js';
import { pricesForCall } from '../../src/modules/model-spend/pricing.js';

/** Shaped like OpenAI's, whose prices rise for a call of 272k tokens and up. */
const tiered: ModelPrice = {
  input: 0.1,
  output: 0.5,
  cacheRead: 0.01,
  cacheWrite: 0.125,
  tiers: [
    {
      fromContext: 272_000,
      input: 0.2,
      output: 0.75,
      cacheRead: 0.02,
      cacheWrite: 0.25,
    },
  ],
};
const noCacheWritePrice: ModelPrice = {
  input: 0.2,
  output: 1.25,
  cacheRead: 0.02,
  tiers: [],
};

const call = (over: Partial<Parameters<typeof pricesForCall>[1]> = {}) => ({
  inputTokens: 1_000,
  outputTokens: 100,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  ...over,
});

describe('the prices one call is charged at', () => {
  it.each([
    {
      name: 'a call below the tier pays the base prices',
      price: tiered,
      tokens: call({ inputTokens: 1_000, cacheReadTokens: 270_999 }),
      charged: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
    },
    {
      // Its whole context counts, the cache included, and the tier applies
      // from its threshold, not after it.
      name: 'a call whose context reaches the tier pays the tier',
      price: tiered,
      tokens: call({ inputTokens: 1_000, cacheReadTokens: 271_000 }),
      charged: { input: 0.2, output: 0.75, cacheRead: 0.02, cacheWrite: 0.25 },
    },
    {
      name: 'a kind of token the price leaves out, used, cannot be priced',
      price: noCacheWritePrice,
      tokens: call({ cacheWriteTokens: 50 }),
      charged: null,
    },
    {
      name: 'a kind of token the price leaves out, unused, costs nothing',
      price: noCacheWritePrice,
      tokens: call(),
      charged: { input: 0.2, output: 1.25, cacheRead: 0.02, cacheWrite: 0 },
    },
    {
      name: 'a model with no price cannot be priced',
      price: undefined,
      tokens: call(),
      charged: null,
    },
  ])('$name', ({ price, tokens, charged }) => {
    expect(pricesForCall(price, tokens)).toStrictEqual(charged);
  });
});

describe("Cursor's rates", () => {
  // Fails if someone drops Cursor's rates or keys them by a name other than
  // the model a Cursor run is given (`images/cursor/models`): every Cursor
  // call would then be unpriced and its spend partial.
  it.each(['composer-2.5', 'composer-2.5-fast'])(
    'prices a call on %s',
    (model) => {
      expect(
        pricesForCall(modelPriceOf('cursor', model), call()),
      ).not.toBeNull();
    },
  );
});

describe("Antigravity's and Codex's new models", () => {
  // Fails if someone drops pricing for any newly added Google or OpenAI
  // simulation model, leaving its execution spend unpriced (cost = null).
  it.each([
    ['google', 'gemini-4-hydrogen'],
    ['google', 'gemini-4-carbon'],
    ['google', 'gemini-4-neon'],
    ['openai', 'gpt-6.2-astra'],
    ['openai', 'gpt-6.2-sol'],
    ['openai', 'gpt-6.1-terra'],
  ] as const)('prices %s/%s', (provider, model) => {
    expect(pricesForCall(modelPriceOf(provider, model), call())).not.toBeNull();
  });
});
