import type { ReactNode } from 'react';
import { ArrowRight } from 'lucide-react';

import { cn } from '../lib/utils';
import { Button } from './button';
import { MetaSeparator } from './meta-separator';

// The strip is the 86px brief with its action on the right. The hero is the
// 180px brief: an illustration on the left, a headline, the brief and its
// actions below.
function Brief({
  eyebrow,
  meta,
  children,
  action,
  size = 'strip',
  title,
  illustration,
  className,
}: {
  eyebrow: string;
  meta?: string;
  children: ReactNode;
  action?: ReactNode;
  size?: 'strip' | 'hero';
  /** The hero's headline. */
  title?: string;
  /** The hero's illustration, decorative. */
  illustration?: ReactNode;
  className?: string;
}) {
  const heading = (
    <div className="flex items-center gap-2 font-numeric text-xs leading-4 font-medium">
      <span className="tracking-[0.08em] uppercase">{eyebrow}</span>
      {meta ? (
        <>
          <MetaSeparator />
          <span className="text-muted-foreground">{meta}</span>
        </>
      ) : null}
    </div>
  );
  if (size === 'hero') {
    return (
      <aside
        data-slot="brief"
        data-size="hero"
        className={cn(
          'flex min-h-[180px] w-full items-center gap-6 overflow-hidden rounded-md border border-[var(--color-border-control)] bg-card py-5 pr-6',
          illustration ? 'pl-2.5' : 'pl-6',
          className,
        )}
      >
        {illustration ? (
          <div aria-hidden="true" className="w-[220px] shrink-0">
            {illustration}
          </div>
        ) : null}
        <div className="flex min-w-0 flex-1 flex-col">
          {heading}
          {title ? (
            <p className="mt-1.5 text-xl leading-[26px] font-semibold text-[var(--color-text-primary)]">
              {title}
            </p>
          ) : null}
          <div className="mt-1.5 text-sm leading-[21px] text-[var(--color-text-secondary)]">
            {children}
          </div>
          {action ? (
            <div className="mt-3 flex flex-wrap items-center gap-2.5">
              {action}
            </div>
          ) : null}
        </div>
      </aside>
    );
  }
  return (
    <aside
      data-slot="brief"
      data-size="strip"
      className={cn(
        'flex min-h-[86px] w-full items-center gap-6 overflow-hidden rounded-md border border-[var(--color-border-control)] bg-card px-5 py-[18px]',
        className,
      )}
    >
      <div className="min-w-0 flex-1">
        <div className="mb-2">{heading}</div>
        <div className="text-base leading-6 text-[var(--color-text-label)] dark:text-[var(--color-text-secondary)]">
          {children}
        </div>
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </aside>
  );
}

function BriefAction({
  children,
  ...props
}: React.ComponentProps<typeof Button>) {
  return (
    <Button variant="outline" {...props}>
      {children}
      <ArrowRight aria-hidden="true" />
    </Button>
  );
}

export { Brief, BriefAction };
