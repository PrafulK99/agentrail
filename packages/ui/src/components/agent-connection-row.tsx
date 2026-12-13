import type { ReactNode } from 'react';

import { cn } from '../lib/utils';

function AgentConnectionRow({
  icon,
  title,
  description,
  action,
  className,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  action: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex min-h-16 w-full items-center rounded-md border border-[var(--color-border-button)] bg-card px-3.5',
        className,
      )}
    >
      <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-[var(--color-bg-agent-tile)] [&_svg]:size-[18px]">
        {icon}
      </span>
      <div className="ml-3 min-w-0 flex-1">
        <p className="truncate text-sm leading-5 font-medium">{title}</p>
        <p className="truncate text-xs leading-[17px] text-muted-foreground">
          {description}
        </p>
      </div>
      <div className="ml-4 shrink-0">{action}</div>
    </div>
  );
}

export { AgentConnectionRow };
