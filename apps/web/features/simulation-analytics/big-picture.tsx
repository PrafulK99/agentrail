import type { ReactNode } from 'react';
import { Lightbulb } from 'lucide-react';
import { Card } from '@agentrail/ui/components/card';
import { Progress } from '@agentrail/ui/components/progress';
import { cn } from '@agentrail/ui/lib/utils';

type Tone = 'you' | 'competitor' | 'low' | 'warning' | 'success';

/**
 * The headline numbers of a view in one bordered card, the cells split by
 * hairlines. The lines are the card's own colour showing through a 1px gap,
 * so they stay whole however the cells wrap.
 */
export function KpiStrip({
  columns,
  label,
  className,
  children,
}: {
  columns: 3 | 4;
  /** Names the group for a screen reader. */
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Card
      role="group"
      aria-label={label}
      className={cn('min-w-0 py-0', className)}
    >
      <StripCells columns={columns}>{children}</StripCells>
    </Card>
  );
}

function StripCells({
  columns,
  className,
  children,
}: {
  columns: 3 | 4;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        'grid gap-px bg-foreground/10',
        columns === 4 ? 'grid-cols-2 xl:grid-cols-4' : 'grid-cols-3',
        className,
      )}
    >
      {children}
    </div>
  );
}

/**
 * One headline number: its label, the value with a unit or a band pill on
 * the right, a muted line under it and, when it has one, a 3px bar.
 */
export function KpiCell({
  label,
  value,
  unit,
  badge,
  line,
  bar,
  muted = false,
}: {
  label: ReactNode;
  value: ReactNode;
  /** A word after the value, such as "steps". */
  unit?: string | undefined;
  badge?: ReactNode;
  line?: ReactNode;
  bar?: { value: number; tone: Tone; label: string } | null;
  /** The value reads as not yet settled: too few runs, or nothing counted. */
  muted?: boolean;
}) {
  return (
    <div
      data-slot="kpi-cell"
      className="flex min-w-0 flex-col gap-1.5 bg-card px-5 py-4"
    >
      <span className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium">
        {label}
      </span>
      <span className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
        <span className="flex min-w-0 items-baseline gap-1.5">
          <span
            className={cn(
              'font-numeric text-[28px] leading-9 font-semibold tabular-nums',
              muted && 'text-muted-foreground',
            )}
          >
            {value}
          </span>
          {unit ? (
            <span className="text-xs text-muted-foreground">{unit}</span>
          ) : null}
        </span>
        {badge ? <span className="self-center">{badge}</span> : null}
      </span>
      {line ? (
        <span className="text-xs text-muted-foreground tabular-nums">
          {line}
        </span>
      ) : null}
      {bar ? (
        <Progress
          size="xs"
          className="mt-1.5"
          value={Math.max(0, Math.min(bar.value * 100, 100))}
          tone={bar.tone}
          aria-label={bar.label}
        />
      ) : null}
    </div>
  );
}

/** One plain-English line that says what the numbers above add up to, with the place to look next. */
export function Takeaway({
  children,
  action,
}: {
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div
      role="note"
      className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-[var(--tone-info-line)] bg-[var(--tone-info-bg)] px-4 py-3 text-sm"
    >
      <span className="flex min-w-0 flex-1 items-center gap-2.5">
        <Lightbulb
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground"
        />
        <span className="min-w-0">{children}</span>
      </span>
      {action ? <span className="shrink-0">{action}</span> : null}
    </div>
  );
}

/** A takeaway's words: what goes well, then in bold what does not. */
export function TakeawayText({
  lead,
  emphasis,
}: {
  lead: string | null;
  emphasis: string | null;
}) {
  return (
    <>
      {lead}
      {lead && emphasis ? ', ' : null}
      {emphasis ? <strong className="font-semibold">{emphasis}</strong> : '.'}
    </>
  );
}

/**
 * The hero of a view: an eyebrow, a one-sentence headline, what it means,
 * the next actions and, beside it, the numbers it is read from. Its
 * headline numbers sit along the bottom of the same card.
 */
export function BigPicture({
  eyebrow,
  title,
  body,
  actions,
  aside,
  footer,
}: {
  eyebrow: string;
  title: ReactNode;
  body?: ReactNode;
  actions?: ReactNode;
  aside?: ReactNode;
  /** The KpiCells along the bottom of the card. */
  footer?: { columns: 3 | 4; label: string; cells: ReactNode } | undefined;
}) {
  return (
    <Card className="min-w-0 gap-0 py-0">
      <div className="grid gap-x-10 gap-y-6 px-8 py-7 xl:grid-cols-[minmax(0,1fr)_minmax(0,400px)]">
        <div className="flex min-w-0 flex-col gap-3">
          <span className="text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase">
            {eyebrow}
          </span>
          <h2 className="text-2xl leading-8 font-semibold tracking-[-0.01em] text-balance">
            {title}
          </h2>
          {body ? (
            <p className="max-w-[60ch] text-sm leading-6 text-[var(--color-text-secondary)]">
              {body}
            </p>
          ) : null}
          {actions ? (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {actions}
            </div>
          ) : null}
        </div>
        {aside ? <div className="min-w-0 self-center">{aside}</div> : null}
      </div>
      {footer ? (
        <div
          role="group"
          aria-label={footer.label}
          className="border-t border-foreground/10"
        >
          <StripCells columns={footer.columns}>{footer.cells}</StripCells>
        </div>
      ) : null}
    </Card>
  );
}

/** A number in a hero headline, in the danger colour when it is the bad news. */
export function HeadlineNumber({
  children,
  bad = false,
}: {
  children: ReactNode;
  bad?: boolean;
}) {
  return (
    <span
      className={cn(
        'font-numeric tabular-nums',
        bad && 'text-[var(--color-text-danger)]',
      )}
    >
      {children}
    </span>
  );
}
