import type { SimulationAnalyticsContext } from '@agentrail/contracts';

/** A model × agent pair as people say it: "Claude Code · Sonnet 5.5". */
export function pairName(context: SimulationAnalyticsContext, id: string) {
  const pair = context.pairs.find((one) => one.id === id);
  return pair ? `${pair.agentDisplayName} · ${pair.modelDisplayName}` : id;
}
