import type { SimulationAnalyticsContext } from '@agentrail/contracts';
import { cn } from '@agentrail/ui/lib/utils';
import { AgentLogo } from '../simulations/agent-logo';

/**
 * A pair over two lines, as a card or column heads it: the agent's mark,
 * its name in bold, and the model it ran in monospace under it.
 */
export function PairStack({
  context,
  id,
  className,
}: {
  context: SimulationAnalyticsContext;
  id: string;
  className?: string | undefined;
}) {
  const pair = context.pairs.find((one) => one.id === id);
  if (pair === undefined) return id;
  return (
    <span className={cn('flex min-w-0 items-center gap-2.5', className)}>
      <AgentLogo agent={pair.agent} provider="" className="size-7 shrink-0" />
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-sm font-semibold">
          {pair.agentDisplayName}
        </span>
        <span className="truncate font-mono text-xs text-muted-foreground">
          {pair.modelDisplayName}
        </span>
      </span>
    </span>
  );
}
