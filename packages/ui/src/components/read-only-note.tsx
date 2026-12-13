import type { ReactNode } from 'react';
import { Lock } from 'lucide-react';

import { cn } from '../lib/utils';

function ReadOnlyNote({
  children,
  className,
  icon = <Lock aria-hidden="true" />,
}: {
  children: ReactNode;
  className?: string;
  icon?: ReactNode;
}) {
  return (
    <div
      role="note"
      className={cn(
        'flex min-h-10 w-full items-center gap-2.5 rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-bg-disabled)] px-2.5 text-[13px] text-muted-foreground [&_svg]:size-3.5 [&_svg]:shrink-0',
        className,
      )}
    >
      {icon}
      <span>{children}</span>
    </div>
  );
}

export { ReadOnlyNote };
