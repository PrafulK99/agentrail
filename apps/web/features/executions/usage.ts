import { formatUsd, type SimulationUsage } from '@agentrail/contracts';

import { executionDetailCopy as copy } from './copy';

const count = new Intl.NumberFormat('en', { notation: 'compact' });

/**
 * What an attempt spent, as its facts say it: "62K in / 2K out", how many
 * model calls, the cache's share when it had one, and "$0.31". Null is what
 * the gateway could not count or price, which is never shown as nothing spent.
 */
export function usageFacts(usage: SimulationUsage) {
  const {
    tokensIn,
    tokensOut,
    cacheReadTokens,
    cacheWriteTokens,
    providerCalls,
    cost,
  } = usage;
  const cached =
    cacheReadTokens !== null &&
    cacheWriteTokens !== null &&
    Number(cacheReadTokens) + Number(cacheWriteTokens) > 0
      ? {
          read: count.format(Number(cacheReadTokens)),
          written: count.format(Number(cacheWriteTokens)),
        }
      : null;
  return {
    tokens:
      tokensIn === null || tokensOut === null
        ? null
        : {
            in: count.format(Number(tokensIn)),
            out: count.format(Number(tokensOut)),
          },
    calls: providerCalls,
    cached,
    cost: cost === null ? null : formatUsd(cost),
  };
}

/**
 * The line under the tokens: how many model calls, and the cache's share when
 * it had one. Null when there is nothing to add.
 */
export function usageDetail(
  facts: ReturnType<typeof usageFacts>,
): string | null {
  const parts = [
    facts.calls === null ? null : copy.modelCalls(facts.calls),
    facts.cached === null
      ? null
      : copy.tokensCached(facts.cached.read, facts.cached.written),
  ].filter((part) => part !== null);
  return parts.length === 0 ? null : parts.join(' · ');
}
