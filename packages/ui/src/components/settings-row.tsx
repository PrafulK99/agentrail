import type { ReactNode } from 'react';

import { cn } from '../lib/utils';

function SettingsRow({
  title,
  description,
  children,
  className,
}: {
  title: string;
  description: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={cn(
        'grid min-h-25 grid-cols-1 gap-6 border-b border-[var(--color-border-subtle)] py-7 last:border-b-0 md:grid-cols-[264px_minmax(0,1fr)] md:gap-8',
        className,
      )}
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <h2 className="text-sm leading-5 font-semibold">{title}</h2>
        <p className="text-[13px] leading-[19px] text-muted-foreground">
          {description}
        </p>
      </div>
      <div className="flex min-w-0 items-start pt-0.5">{children}</div>
    </section>
  );
}

export { SettingsRow };
