import { useId, type ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '@agentrail/ui/lib/utils';

/**
 * One card of the journey's Report: a titled header with an optional icon,
 * figure or control, its body, and a muted line under it.
 */
export function JourneyPanel({
  title,
  icon: Icon,
  figure,
  action,
  foot,
  className,
  children,
}: {
  title: string;
  icon?: LucideIcon;
  figure?: ReactNode;
  action?: ReactNode;
  foot?: string;
  className?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className={cn('flex min-w-0 flex-col border bg-card', className)}
    >
      <div className="flex min-h-10 items-center gap-2 border-b px-3 py-2">
        {Icon ? (
          <Icon aria-hidden="true" className="size-3.5 shrink-0" />
        ) : null}
        <h3 id={id} className="text-[13px] font-semibold">
          {title}
        </h3>
        {figure !== undefined ? (
          <span className="ml-auto font-mono text-lg font-semibold tabular-nums">
            {figure}
          </span>
        ) : null}
        {action !== undefined ? <div className="ml-auto">{action}</div> : null}
      </div>
      <div className="min-w-0 flex-1 p-3">{children}</div>
      {foot !== undefined ? (
        <p className="border-t px-3 py-2 text-[11px] text-muted-foreground">
          {foot}
        </p>
      ) : null}
    </section>
  );
}
