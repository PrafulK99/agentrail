import type { AttemptModelUsage } from '@agentrail/contracts';

/**
 * Claude Code's `modelUsage` as one cost per model: each key's `costUSD`
 * under its canonical model, summed, so two keys that name one model (a
 * long-context variant beside the plain one) are one model's cost, never
 * two rows of which one is dropped.
 */
export function agentModelCosts(
  modelUsage: AttemptModelUsage['modelUsage'],
): { readonly model: string; readonly costUsd: number }[] {
  const costs = new Map<string, number>();
  for (const [key, entry] of Object.entries(modelUsage)) {
    const model = entry.canonicalModel ?? key;
    costs.set(model, (costs.get(model) ?? 0) + entry.costUSD);
  }
  return [...costs].map(([model, costUsd]) => ({ model, costUsd }));
}
