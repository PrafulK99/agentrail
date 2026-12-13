import type {
  SimulationModelUsage,
  SimulationUsage,
} from '@agentrail/contracts';

import type {
  listUsageByModelForExecutions,
  sumUsageByExecution,
} from './usage-repository.js';

type UsageRow = Awaited<ReturnType<typeof sumUsageByExecution>>[number];
type ModelUsageRow = Awaited<
  ReturnType<typeof listUsageByModelForExecutions>
>[number];

/**
 * Null, never zero, when unknown: zero would be a claim, null is the truth.
 * An attempt with no row counted nothing, and a run nobody has claimed has no
 * attempt to have spent anything.
 */
export function usageOf(
  usage: UsageRow | undefined,
  byModel: readonly SimulationModelUsage[] = [],
): SimulationUsage {
  return {
    tokensIn: usage?.input_tokens ?? null,
    tokensOut: usage?.output_tokens ?? null,
    cacheReadTokens: usage?.cache_read_tokens ?? null,
    cacheWriteTokens: usage?.cache_write_tokens ?? null,
    reasoningTokens: usage?.reasoning_tokens ?? null,
    totalTokens: usage?.total_tokens ?? null,
    providerCalls: usage?.provider_calls ?? null,
    cost: usage?.cost ?? null,
    byModel: [...byModel],
  };
}

/** Each attempt's usage by its id, for reading many attempts at once. */
export function usageByExecution(
  rows: readonly UsageRow[],
): ReadonlyMap<string, UsageRow> {
  return new Map(rows.map((row) => [row.execution_id, row]));
}

/** Each attempt's per-model usage breakdown, indexed by execution id. */
export function modelUsageByExecution(
  rows: readonly ModelUsageRow[],
): ReadonlyMap<string, readonly SimulationModelUsage[]> {
  const byExecution = new Map<string, SimulationModelUsage[]>();
  for (const row of rows) {
    let list = byExecution.get(row.execution_id);
    if (list === undefined) {
      list = [];
      byExecution.set(row.execution_id, list);
    }
    list.push({
      provider: row.provider,
      model: row.model,
      tokensIn: row.input_tokens,
      tokensOut: row.output_tokens,
      cacheReadTokens: row.cache_read_tokens,
      cacheWriteTokens: row.cache_write_tokens,
      reasoningTokens: row.reasoning_tokens,
      totalTokens: row.total_tokens,
      providerCalls: row.provider_calls,
      cost: row.cost,
    });
  }
  return byExecution;
}
