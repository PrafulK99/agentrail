import { sql, type DatabaseExecutor } from '@agentrail/db';

import type { TokenPrices } from '../../adapters/models-dev/model-prices.js';
import type { SpendAttribution } from '../../ports/model-spend.js';

interface SpendTokens {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
}

/**
 * What a recorded call cost: its tokens at the model's rates, or an amount
 * already worked out per call (a discovery attempt's per-model total, which
 * Claude Code sums call by call). Null when the model has no price.
 */
export type SpendAmount =
  | {
      readonly tokens: SpendTokens;
      readonly prices: Required<TokenPrices> | null;
    }
  | { readonly usd: number };

function estimatedUsd(amount: SpendAmount) {
  if ('usd' in amount) return String(amount.usd);
  const { tokens, prices } = amount;
  if (prices === null) return null;
  return sql<string>`(
    ${tokens.inputTokens}::numeric * ${prices.input}::numeric
    + ${tokens.outputTokens}::numeric * ${prices.output}::numeric
    + ${tokens.cacheReadTokens}::numeric * ${prices.cacheRead}::numeric
    + ${tokens.cacheWriteTokens}::numeric * ${prices.cacheWrite}::numeric
  ) / 1000000`;
}

/** One billed call, as it is written. */
export interface SpendRow {
  readonly attribution: SpendAttribution;
  readonly callId: string;
  readonly provider: string;
  readonly model: string;
  readonly occurredAt: Date;
  readonly amount: SpendAmount;
}

/**
 * Billed calls' spend, in one statement, each once: a call id already
 * recorded for its source is left as it is. Answers the call ids this write
 * recorded.
 */
export async function insertModelSpend(
  db: DatabaseExecutor,
  rows: readonly [SpendRow, ...SpendRow[]],
): Promise<readonly string[]> {
  const inserted = await db
    .insertInto('model_spend')
    .values(
      rows.map(({ attribution, ...call }) => ({
        org_id: attribution.orgId,
        workspace_id: attribution.workspaceId,
        feature: attribution.feature,
        source: attribution.source,
        resource_type: attribution.resource?.type ?? null,
        resource_id: attribution.resource?.id ?? null,
        call_id: call.callId,
        provider: call.provider,
        model: call.model,
        occurred_at: call.occurredAt,
        estimated_usd: estimatedUsd(call.amount),
        billed_usd: null,
      })),
    )
    .onConflict((conflict) =>
      conflict
        .columns(['org_id', 'workspace_id', 'source', 'call_id'])
        .doNothing(),
    )
    .returning('call_id')
    .execute();
  return inserted.map(({ call_id }) => call_id);
}

/** One billed call's spend, once. Answers whether this write recorded it. */
export async function recordModelSpend(
  db: DatabaseExecutor,
  row: SpendRow,
): Promise<boolean> {
  return (await insertModelSpend(db, [row])).length > 0;
}
