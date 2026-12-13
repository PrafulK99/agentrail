import type { ReactNode } from 'react';

import { cn } from '../lib/utils';
import { Tooltip, TooltipContent, TooltipTrigger } from './tooltip';

const sizes = {
  32: 'size-8 [&>*]:size-5',
  28: 'size-7 [&>*]:size-4',
  20: 'size-5 [&>*]:size-3.5',
} as const;

// A coding agent's logo on its tile. With a label, the tile takes focus and
// names the agent in a tooltip, for tables where the logo stands alone.
function AgentTile({
  size = 32,
  label,
  children,
  className,
}: {
  size?: keyof typeof sizes;
  label?: string;
  children: ReactNode;
  className?: string | undefined;
}) {
  const tile = (
    <span
      data-slot="agent-tile"
      tabIndex={label === undefined ? undefined : 0}
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-md bg-[var(--color-bg-agent-tile)] outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]',
        sizes[size],
        className,
      )}
    >
      {children}
    </span>
  );
  if (label === undefined) return tile;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{tile}</TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

export { AgentTile };
