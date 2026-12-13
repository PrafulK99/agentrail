import type { ReactNode } from 'react';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { formatUsd, type SimulationEfficiency } from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { Progress } from '@agentrail/ui/components/progress';
import { cn } from '@agentrail/ui/lib/utils';
import { routes } from '../../lib/routes';
import { secondsLabel } from '../executions/format';
import { BigPicture, HeadlineNumber, KpiCell } from './big-picture';
import { analyticsScreenCopy } from './screen-copy';
import { effortHeroView, type EffortPhase, type PhaseSlice } from './takeaways';

const copy = analyticsScreenCopy.effortHero;

/** Each phase's colour, the same in the bar and beside its row. */
const PHASE_COLOR = {
  research: 'bg-[var(--color-tab-indicator)]',
  verify: 'bg-[var(--chart-1)]',
  understand: 'bg-[var(--color-progress-competitor)]',
} as const satisfies Record<EffortPhase, string>;

const compact = new Intl.NumberFormat('en-US', {
  notation: 'compact',
  maximumFractionDigits: 1,
});

/**
 * Agent effort's big picture: where agents spend their time across the
 * period's timed runs, a link to the latest run, and a typical, a failed and
 * a blocked job with what a run costs. Nothing before any run is counted.
 */
export function EffortHero({
  hero,
}: {
  hero: SimulationEfficiency['effortHero'];
}) {
  const view = effortHeroView(hero);
  if (view === null) return null;
  const { dominant, slices, latest, story } = view;
  return (
    <BigPicture
      eyebrow={analyticsScreenCopy.bigPicture}
      title={
        dominant === null ? (
          untimedHeadline(view.hero)
        ) : (
          <>
            <HeadlineNumber bad>{copy.sharePct(dominant.share)}</HeadlineNumber>{' '}
            {copy.headline[dominant.phase]}
          </>
        )
      }
      body={story || undefined}
      actions={
        <>
          <Button asChild size="sm">
            <Link href={routes.recommendations}>
              {copy.seeFixes}
              <ArrowRight aria-hidden="true" />
            </Link>
          </Button>
          {latest ? (
            <Button asChild size="sm" variant="secondary">
              <Link href={routes.execution(latest.runId)}>
                {copy.openLatest}
              </Link>
            </Button>
          ) : null}
        </>
      }
      aside={
        slices === null ? (
          <EffortSummary hero={view.hero} />
        ) : (
          <div className="rounded-lg border border-[var(--color-border-subtle)] px-5 py-4">
            <PhaseBox
              title={copy.phasesTitle(view.hero.runCount)}
              total={view.totalSeconds}
              slices={slices}
            />
          </div>
        )
      }
      footer={{
        columns: 4,
        label: copy.stripLabel,
        cells: <EffortCells hero={view.hero} />,
      }}
    />
  );
}

type Hero = NonNullable<SimulationEfficiency['effortHero']>;

function untimedHeadline(hero: Hero) {
  if (hero.blockedWorkflowCount > 0)
    return copy.blockedHeadline(hero.blockedWorkflowCount);
  if (hero.avgCostPerRunUsd !== null)
    return copy.costHeadline(formatUsd(hero.avgCostPerRunUsd));
  return copy.runHeadline(hero.runCount);
}

function EffortSummary({ hero }: { hero: Hero }) {
  const rows = [
    {
      label: copy.succeededRuns,
      steps: hero.typicalSucceededSteps,
      tone: 'success',
    },
    {
      label: copy.failedRuns,
      steps: hero.failedDeltaPercent === -100 ? 0 : hero.failedSteps,
      tone: 'low',
    },
  ] as const;
  const most = Math.max(...rows.map(({ steps }) => steps ?? 0));
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-[var(--color-border-subtle)] px-5 py-4">
      <p className="text-sm font-medium">{copy.stepsByOutcome}</p>
      <dl className="flex flex-col gap-3">
        {rows.map(({ label, steps, tone }) => (
          <div key={label} className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-3 text-xs">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="font-semibold tabular-nums">
                {steps === null
                  ? analyticsScreenCopy.none
                  : steps === 0 && tone === 'low'
                    ? copy.noSteps
                    : copy.stepsUnitLabel(Math.round(steps))}
              </dd>
            </div>
            {steps === null ? null : (
              <Progress
                size="sm"
                tone={tone}
                value={most === 0 ? 0 : (steps / most) * 100}
                aria-hidden="true"
              />
            )}
          </div>
        ))}
      </dl>
    </div>
  );
}

/** A typical job, a failed run, the workflows no run finished, and what a run costs. */
function EffortCells({ hero }: { hero: Hero }) {
  const {
    typicalSucceededSteps: typical,
    failedSteps: failed,
    blockedWorkflowCount: blocked,
    avgCostPerRunUsd: cost,
    avgTokensPerRun: tokens,
  } = hero;
  const most = Math.max(typical ?? 0, failed ?? 0);
  return (
    <>
      <StepsCell
        label={<Dot tone="success">{copy.typical}</Dot>}
        steps={typical}
        most={most}
        tone="success"
        name={copy.typical}
        line={copy.typicalLine}
      />
      <StepsCell
        label={<Dot tone="danger">{copy.failed}</Dot>}
        steps={hero.failedDeltaPercent === -100 ? 0 : failed}
        most={most}
        tone="low"
        name={copy.failed}
        line={
          failed === 0 || hero.failedDeltaPercent === -100
            ? copy.noSteps
            : copy.failedLine(hero.failedDeltaPercent)
        }
      />
      <KpiCell
        label={
          <Dot tone={blocked > 0 ? 'danger' : 'neutral'}>{copy.blocked}</Dot>
        }
        value={blocked.toLocaleString('en-US')}
        unit={copy.blockedUnit(blocked)}
        line={
          blocked === 0
            ? copy.blockedNone
            : copy.blockedLine(hero.blockedWorkflowSampleSteps)
        }
      />
      <KpiCell
        label={<Dot tone="neutral">{copy.cost}</Dot>}
        value={cost === null ? analyticsScreenCopy.none : formatUsd(cost)}
        muted={cost === null}
        line={copy.costLine(
          tokens === null ? null : compact.format(tokens),
          hero.runCount,
        )}
      />
    </>
  );
}

/** A median step count with its bar against the larger of the typical and failed counts; a dash with none. */
function StepsCell({
  label,
  steps,
  most,
  tone,
  name,
  line,
}: {
  label: ReactNode;
  steps: number | null;
  most: number;
  tone: 'success' | 'low';
  name: string;
  line: string;
}) {
  if (steps === null)
    return (
      <KpiCell
        label={label}
        value={analyticsScreenCopy.none}
        muted
        line={line}
      />
    );
  return (
    <KpiCell
      label={label}
      value={round(steps)}
      unit={copy.stepsUnit(steps)}
      line={line}
      bar={most === 0 ? null : { value: steps / most, tone, label: name }}
    />
  );
}

const round = (steps: number) => Math.round(steps).toLocaleString('en-US');

const DOT_TONE = {
  success: 'bg-[var(--dot-success)]',
  danger: 'bg-[var(--color-bg-danger-solid)]',
  neutral: 'bg-[var(--dot-neutral)]',
} as const;

function Dot({
  tone,
  children,
}: {
  tone: keyof typeof DOT_TONE;
  children: string;
}) {
  return (
    <span className="flex items-center gap-2 font-normal text-muted-foreground">
      <span
        aria-hidden="true"
        className={cn('size-1.5 shrink-0 rounded-full', DOT_TONE[tone])}
      />
      {children}
    </span>
  );
}

/** The period's split of time by phase: the total, one stacked bar, and each phase's share and seconds. */
function PhaseBox({
  title,
  total,
  slices,
}: {
  title: string;
  total: number;
  slices: readonly PhaseSlice[];
}) {
  const label = copy.phaseBar(
    slices.map((slice) =>
      copy.phasePart(copy.phases[slice.phase], copy.sharePct(slice.share)),
    ),
  );
  return (
    <div className="flex flex-col gap-3">
      <span className="flex items-baseline justify-between gap-3 text-[13px]">
        <span className="text-muted-foreground">{title}</span>
        <span className="font-numeric font-semibold tabular-nums">
          {secondsLabel(total)}
        </span>
      </span>
      <span
        role="img"
        aria-label={label}
        className="flex h-2.5 w-full gap-0.5 overflow-hidden rounded-[2px]"
      >
        {slices
          .filter((slice) => slice.share > 0)
          .map((slice) => (
            <span
              key={slice.phase}
              className={cn('h-full', PHASE_COLOR[slice.phase])}
              style={{ width: `${String(slice.share * 100)}%` }}
            />
          ))}
      </span>
      <ul className="flex flex-col gap-1.5 text-[13px]">
        {slices.map((slice) => (
          <li
            key={slice.phase}
            className="grid grid-cols-[minmax(0,1fr)_48px_56px] items-center gap-2"
          >
            <span className="flex items-center gap-2">
              <span
                aria-hidden="true"
                className={cn(
                  'size-2 shrink-0 rounded-full',
                  PHASE_COLOR[slice.phase],
                )}
              />
              {copy.phases[slice.phase]}
            </span>
            <span className="text-right font-semibold tabular-nums">
              {copy.sharePct(slice.share)}
            </span>
            <span className="text-right text-xs text-muted-foreground tabular-nums">
              {secondsLabel(slice.seconds)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
