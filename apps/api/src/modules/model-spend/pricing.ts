import type {
  ModelPrice,
  TokenPrices,
} from '../../adapters/models-dev/model-prices.js';

/** What one provider call spent, each token counted once. */
export interface CallTokens {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
}

/**
 * The prices one call is charged at, in US dollars per million tokens of
 * each kind -- or null when it cannot be priced: its model has no price, or
 * it used a kind of token its price leaves out. Never a guess, and never
 * free: an unpriced call makes its run's cost unknown.
 *
 * Each call is priced on its own context (input, cache read and cache write
 * together), so a call that reaches a tier's threshold pays that tier, and
 * the calls before it in the same run do not.
 */
export function pricesForCall(
  price: ModelPrice | undefined,
  call: CallTokens,
): Required<TokenPrices> | null {
  if (price === undefined) return null;

  const context =
    call.inputTokens + call.cacheReadTokens + call.cacheWriteTokens;
  let charged: TokenPrices = price;
  let threshold = 0;
  for (const tier of price.tiers) {
    if (context >= tier.fromContext && tier.fromContext > threshold) {
      charged = tier;
      threshold = tier.fromContext;
    }
  }

  if (call.cacheReadTokens > 0 && charged.cacheRead === undefined) return null;
  if (call.cacheWriteTokens > 0 && charged.cacheWrite === undefined) {
    return null;
  }
  return {
    input: charged.input,
    output: charged.output,
    // A kind with no price was not used, by the two checks above, so what it
    // is multiplied by is nothing.
    cacheRead: charged.cacheRead ?? 0,
    cacheWrite: charged.cacheWrite ?? 0,
  };
}
