import type { DatabaseExecutor } from '@agentrail/db';

import { InvariantViolationError } from '../../errors/index.js';
import { routeProviderOf } from '../../ports/model-client.js';
import type { SpendAttribution } from '../../ports/model-spend.js';
import { insertModelSpend } from './repository.js';

/**
 * What an agent running outside this API spent, as the agent itself totals
 * it per model when it ends (a brand discovery attempt's Claude Code): one
 * `model_spend` row per model, at the agent's own cost, which it sums call
 * by call at each call's rates, in one statement. Keyed by the unit of work
 * and the model, so totals sent again are counted once. The provider is the one the agent's
 * model route names.
 */
export async function recordAgentModelTotals(
  db: DatabaseExecutor,
  totals: {
    readonly attribution: SpendAttribution & {
      readonly resource: { readonly id: string };
    };
    /** The agent's model route, `provider:model`. */
    readonly route: string;
    readonly endedAt: Date;
    readonly models: readonly {
      readonly model: string;
      readonly costUsd: number;
    }[];
  },
): Promise<void> {
  const provider = routeProviderOf(totals.route);
  if (provider === undefined)
    throw new InvariantViolationError(
      `the agent's model route ${totals.route} names no provider`,
    );
  const [first, ...rest] = totals.models.map((model) => ({
    attribution: totals.attribution,
    callId: `${totals.attribution.resource.id}:${model.model}`,
    provider,
    model: model.model,
    occurredAt: totals.endedAt,
    amount: { usd: model.costUsd },
  }));
  // An agent that printed usage for no model spent nothing to record.
  if (first === undefined) return;
  await insertModelSpend(db, [first, ...rest]);
}
