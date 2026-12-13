import type { Cost } from '@opencode-ai/models';
import { providers } from '@opencode-ai/models/snapshot';

/**
 * Model list rates from the installed Models.dev snapshot and Cursor's
 * published Composer rates. Nothing here calls the network.
 */

/** US dollars per million tokens of each kind. Absent: that kind has no price. */
export interface TokenPrices {
  readonly input: number;
  readonly output: number;
  readonly cacheRead?: number;
  readonly cacheWrite?: number;
}

export interface ModelPrice extends TokenPrices {
  /**
   * Higher prices for a call whose context, from this many tokens up, is
   * large -- OpenAI's above 272k. Each call is priced on its own context.
   */
  readonly tiers: ReadonlyArray<TokenPrices & { readonly fromContext: number }>;
}

/** A provider's name for a dated snapshot of a model: `gpt-5.4-nano-2026-03-17`. */
const DATE_SUFFIX = /-\d{4}-\d{2}-\d{2}$/;

// Cursor's published Composer 2.5 rates, checked 2026-11-21:
// https://cursor.com/docs/models/cursor-composer-2-5#pricing. Models.dev does
// not list Cursor; the run's model name says which of the two applies.
const CURSOR_PRICES: Readonly<Partial<Record<string, ModelPrice>>> = {
  'composer-2.5': {
    input: 0.5,
    output: 2.5,
    cacheRead: 0.2,
    tiers: [],
  },
  'composer-2.5-fast': {
    input: 3,
    output: 15,
    cacheRead: 0.5,
    tiers: [],
  },
};

/**
 * The model's prices by its exact name; for a dated snapshot models.dev does
 * not list, the undated model's. A snapshot it does list keeps its own price.
 */
export function modelPriceOf(
  provider: string,
  model: string,
): ModelPrice | undefined {
  if (provider === 'cursor') {
    return Object.hasOwn(CURSOR_PRICES, model)
      ? CURSOR_PRICES[model]
      : undefined;
  }
  const models = providers[provider]?.models;
  const cost = (models?.[model] ?? models?.[model.replace(DATE_SUFFIX, '')])
    ?.cost;
  if (cost === undefined) return undefined;
  return {
    ...pricesOf(cost),
    tiers: (cost.tiers ?? []).map((tier) => ({
      ...pricesOf(tier),
      fromContext: tier.tier.size,
    })),
  };
}

function pricesOf(cost: Cost): TokenPrices {
  return {
    input: cost.input,
    output: cost.output,
    ...(cost.cache_read === undefined ? {} : { cacheRead: cost.cache_read }),
    ...(cost.cache_write === undefined ? {} : { cacheWrite: cost.cache_write }),
  };
}
