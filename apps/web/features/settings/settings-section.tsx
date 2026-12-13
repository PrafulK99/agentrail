import type { ReactNode } from 'react';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { cn } from '@agentrail/ui/lib/utils';
import { aboutLabel } from '../../copy/tooltips';

// Label column, 32px gap and 28px padding shared by the settings rows.
export function SettingsSection({
  title,
  hint,
  tip,
  children,
  className,
}: {
  title: string;
  hint?: string;
  /** An explanation of the section's term, shown beside its title. */
  tip?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={cn(
        'grid grid-cols-1 gap-6 border-b border-[var(--color-border-subtle)] py-7 last:border-b-0 md:grid-cols-[264px_minmax(0,1fr)] md:gap-8',
        className,
      )}
    >
      <div className="flex min-w-0 flex-col gap-1">
        <h2 className="flex items-center gap-1 text-sm leading-5 font-semibold">
          {title}
          {tip === undefined ? null : (
            <InfoTip label={aboutLabel(title)}>{tip}</InfoTip>
          )}
        </h2>
        {hint === undefined ? null : (
          <p className="text-[13px] leading-[19px] text-muted-foreground">
            {hint}
          </p>
        )}
      </div>
      <div className="flex min-w-0 flex-col items-start gap-3">{children}</div>
    </section>
  );
}
