'use client';

import { useMemo, type ReactNode } from 'react';
import type {
  JourneyAlertJob,
  JourneyAlertJobStep,
  JourneyAlertLine,
  JourneyAlertOutsideStop,
  JourneyAlertPeriod,
} from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@agentrail/ui/components/card';
import type { TrendPoint, TrendSeries } from '@agentrail/ui/components/chart';
import { StackedColumnChart } from '@agentrail/ui/components/stacked-column-chart';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@agentrail/ui/components/table';
import { cn } from '@agentrail/ui/lib/utils';
import { AgentName } from './agent-name';
import { Change } from './change';
import { aboutLabel, tooltips } from '../../copy/tooltips';
import { alertsCopy as copy, answerWords, outsideWords } from './copy';
import {
  changeOf,
  isNewInPeriod,
  periodDays,
  stoppedPerDay,
  untracked,
} from './model';
import { StopInspector } from './stop-inspector';

const COLORS = [1, 2, 3, 4, 5] as const;
const formatCount = (value: number) => value.toLocaleString('en-US');
/**
 * A chart's counts: journeys come whole, so the axis labels only its whole
 * ticks and leaves the fractional ones the chart draws between them blank.
 */
const formatChartCount = (value: number) =>
  Number.isInteger(value) ? formatCount(value) : '';

type Rising = 'positive' | 'negative' | 'neutral';

/** One job: its headline, stopped agents per day, funnel, and the open stop. */
export function JobPanel({
  job,
  stopId,
  period,
  now,
  onLine,
  embedded = false,
}: {
  job: JourneyAlertJob;
  stopId: string | undefined;
  period: JourneyAlertPeriod;
  now: Date;
  onLine: (stopId: string) => void;
  embedded?: boolean;
}) {
  const { series, points } = useMemo(() => {
    const chart = stoppedPerDay(job, periodDays(period, now));
    const nextSeries: TrendSeries[] = chart.lines.map((line, index) => ({
      key: line.key,
      label: copy.line(line.kind, line.stepTitle),
      color: COLORS[index % COLORS.length] ?? 1,
    }));
    const nextPoints: TrendPoint[] = chart.points.map((point) => ({
      label: copy.dayLabel(point.day),
      values: point.values,
    }));
    return { series: nextSeries, points: nextPoints };
  }, [job, period, now]);
  const activeStepCount = job.steps.filter((step) => step.inJob).length;
  const inspectorAnswers =
    job.steps
      .flatMap((step) => step.lines)
      .find((line) => line.stopId === stopId)?.answers ?? [];

  const metricsAndChart =
    job.counted === 0 ? (
      <p className="text-sm text-muted-foreground">{copy.noneCounted}</p>
    ) : (
      <div className="flex min-w-0 flex-col gap-5">
        <div className="grid grid-cols-3 gap-4">
          <Stat
            value={copy.headline(job.stopped, job.counted)}
            strong
            label={
              <Change
                change={changeOf(job.stopped, job.previous.stopped)}
                rising="negative"
              />
            }
          />
          <Stat
            value={formatCount(job.counted)}
            label={
              <>
                <span>{copy.counted}</span>
                <Change
                  change={changeOf(job.counted, job.previous.counted)}
                  rising="neutral"
                />
              </>
            }
          />
          <Stat
            value={formatCount(job.finished)}
            label={
              <>
                <span>{copy.finished}</span>
                <Change
                  change={changeOf(job.finished, job.previous.finished)}
                  rising="positive"
                />
              </>
            }
          />
          {job.waitingOnSignIn > 0 ? (
            <p className="col-span-3 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              <span className="text-foreground">
                {copy.signIn(job.waitingOnSignIn)}
              </span>
              <InfoTip label={aboutLabel(copy.signInTerm)}>
                {tooltips.glossary.httpStatus}
              </InfoTip>
              <Change
                change={changeOf(
                  job.waitingOnSignIn,
                  job.previous.waitingOnSignIn,
                )}
                rising="neutral"
              />
              <span>· {copy.signInNote}</span>
            </p>
          ) : null}
        </div>
        <section className="flex flex-col gap-2">
          <h3 className="text-xs text-muted-foreground">{copy.perDay}</h3>
          {series.length === 0 ? (
            <p className="text-sm text-muted-foreground">{copy.noneStopped}</p>
          ) : (
            <StackedColumnChart
              points={points}
              series={series}
              formatValue={formatChartCount}
              label={copy.chart(job.title)}
              showValuesOnHover
              showLegend={series.length > 1}
              {...(period === '30d' ? { labelInterval: 4 } : {})}
            />
          )}
        </section>
        {stopId === undefined ? null : (
          <StopInspector
            key={stopId}
            stopId={stopId}
            period={period}
            answers={inspectorAnswers}
            embedded={embedded}
          />
        )}
        <Funnel
          job={job}
          stopId={stopId}
          period={period}
          now={now}
          onLine={onLine}
        />
        <JobAgents job={job} />
      </div>
    );

  if (embedded) {
    return (
      <div className="flex min-w-0 flex-col gap-4">
        <p className="flex items-center gap-1 text-xs text-muted-foreground">
          {copy.jobMeta(activeStepCount, job.proven, job.inferred)}
          <InfoTip label={aboutLabel(copy.stepLinksTerm)}>
            {tooltips.stepLinks}
          </InfoTip>
        </p>
        {metricsAndChart}
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Card>
        <CardHeader>
          <CardTitle>
            <h2>{job.title}</h2>
          </CardTitle>
          <CardDescription className="flex items-center gap-1">
            {copy.jobMeta(activeStepCount, job.proven, job.inferred)}
            <InfoTip label={aboutLabel(copy.stepLinksTerm)}>
              {tooltips.stepLinks}
            </InfoTip>
          </CardDescription>
        </CardHeader>
        <CardContent>{metricsAndChart}</CardContent>
      </Card>
    </div>
  );
}

function Stat({
  value,
  label,
  strong = false,
}: {
  value: string;
  label: ReactNode;
  strong?: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span
        className={cn(
          'text-xl tabular-nums',
          strong ? 'font-semibold' : 'font-medium',
        )}
      >
        {value}
      </span>
      <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        {label}
      </span>
    </div>
  );
}

/** Counted, then each step's lines, then finished, each beside its change. */
function Funnel({
  job,
  stopId,
  period,
  now,
  onLine,
}: {
  job: JourneyAlertJob;
  stopId: string | undefined;
  period: JourneyAlertPeriod;
  now: Date;
  onLine: (stopId: string) => void;
}) {
  const f = copy.funnel;
  return (
    <Table aria-label={f.label(job.title)}>
      <TableHeader>
        <TableRow>
          <TableHead className="w-9">{f.index}</TableHead>
          <TableHead className="w-1/3">{f.step}</TableHead>
          <TableHead>{f.where}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow>
          <TableCell className="text-muted-foreground">{f.none}</TableCell>
          <TableCell className="whitespace-normal">
            <span className="font-medium">{f.counted}</span>{' '}
            <span className="text-xs text-muted-foreground">
              {f.countedHint}
            </span>
          </TableCell>
          <TableCell>
            <Count
              value={job.counted}
              previous={job.previous.counted}
              rising="neutral"
            />
          </TableCell>
        </TableRow>
        {job.steps.map((step, index) => (
          <TableRow key={step.key}>
            <TableCell className="align-top text-muted-foreground">
              {index + 1}
            </TableCell>
            <TableCell className="align-top whitespace-normal">
              <span className="font-medium">{step.title ?? step.key}</span>
              {!step.inJob ? (
                <span className="block text-xs text-muted-foreground">
                  {f.formerStep}
                </span>
              ) : null}
            </TableCell>
            <TableCell className="whitespace-normal">
              {step.lines.length === 0 ? (
                <span className="text-xs text-muted-foreground">
                  {f.noStop}
                </span>
              ) : (
                <ul className="flex flex-col gap-1">
                  {step.lines.map((line) => (
                    <li key={line.stopId}>
                      <LineButton
                        step={step}
                        line={line}
                        open={line.stopId === stopId}
                        isNew={isNewInPeriod(line.firstSeenAt, period, now)}
                        onSelect={() => onLine(line.stopId)}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </TableCell>
          </TableRow>
        ))}
        <TableRow>
          <TableCell className="text-muted-foreground">{f.none}</TableCell>
          <TableCell className="whitespace-normal">
            <span className="font-medium">{f.finished}</span>{' '}
            <span className="text-xs text-muted-foreground">
              {f.finishedHint}
            </span>
          </TableCell>
          <TableCell>
            <Count
              value={job.finished}
              previous={job.previous.finished}
              rising="positive"
            />
          </TableCell>
        </TableRow>
      </TableBody>
    </Table>
  );
}

/**
 * One way agents stopped at a step. Refused and did-not-continue lines are
 * stops; waiting on sign-in is correct behaviour, shown muted and never as an
 * alert.
 */
function LineButton({
  step,
  line,
  open,
  isNew,
  onSelect,
}: {
  step: JourneyAlertJobStep;
  line: JourneyAlertLine;
  open: boolean;
  isNew: boolean;
  onSelect: () => void;
}) {
  const waiting = line.kind === 'waiting_on_sign_in';
  const words = copy.line(line.kind, step.title ?? step.key);
  return (
    <button
      type="button"
      aria-pressed={open}
      aria-label={copy.funnel.select(words)}
      onClick={onSelect}
      className={cn(
        'grid w-full grid-cols-[2.5rem_minmax(0,1fr)] gap-x-2 gap-y-0.5 rounded-md border-l-2 px-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring @lg:grid-cols-[2.5rem_minmax(0,1fr)_auto]',
        waiting
          ? 'border-l-border text-muted-foreground'
          : 'border-l-[var(--tone-error-ink)]',
        open ? 'bg-accent' : 'hover:bg-muted/50',
      )}
    >
      <span
        className={cn(
          'text-sm font-semibold tabular-nums',
          waiting ? undefined : 'text-[var(--tone-error-ink)]',
        )}
      >
        {formatCount(line.stopped)}
      </span>
      <span className="flex min-w-0 flex-col gap-0.5 text-sm">
        <span className={waiting ? undefined : 'font-medium'}>{words}</span>
        <span className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
          {line.kind === 'refused'
            ? line.answers.map(({ answer, count }) => (
                <span key={answer}>
                  {line.answers.length > 1
                    ? copy.answerCounted(answer, count)
                    : answerWords(answer)}
                </span>
              ))
            : null}
          {line.kind === 'did_not_continue'
            ? [
                // `never_reached` is left out of the answers: the rest made
                // no further request.
                ...(untracked(line) > 0
                  ? [<span key="none">{copy.didNotContinue}</span>]
                  : []),
                ...line.answers.map(({ answer, count }) => (
                  <span key={answer}>{copy.answerCounted(answer, count)}</span>
                )),
              ]
            : null}
          {waiting ? <span>{copy.waitingAnswer}</span> : null}
        </span>
      </span>
      <span className="col-start-2 flex flex-wrap items-center gap-1.5 @lg:col-start-3 @lg:row-start-1 @lg:justify-end">
        <Change
          change={changeOf(line.stopped, line.previousStopped)}
          rising={waiting ? 'neutral' : 'negative'}
        />
        {isNew && !waiting ? (
          <Badge variant="warning">{copy.newBadge}</Badge>
        ) : null}
      </span>
    </button>
  );
}

/** Which agents counted in the job and how each ended, in the period. */
function JobAgents({ job }: { job: JourneyAlertJob }) {
  const a = copy.jobAgents;
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-xs text-muted-foreground">{a.heading}</h3>
      {job.agents.length === 0 ? (
        <p className="text-sm text-muted-foreground">{a.none}</p>
      ) : (
        <Table aria-label={a.label(job.title)}>
          <TableHeader>
            <TableRow>
              <TableHead>{a.agent}</TableHead>
              <TableHead className="w-24">{a.counted}</TableHead>
              <TableHead className="w-24">{a.finished}</TableHead>
              <TableHead className="w-24">{a.stopped}</TableHead>
              <TableHead className="w-32">{a.waiting}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {job.agents.map((agent) => (
              <TableRow key={`${agent.name ?? ''}:${agent.model ?? ''}`}>
                <TableCell className="whitespace-normal">
                  <AgentName name={agent.name} model={agent.model} />
                </TableCell>
                <TableCell>{formatCount(agent.counted)}</TableCell>
                <TableCell>{formatCount(agent.finished)}</TableCell>
                <TableCell>{formatCount(agent.stopped)}</TableCell>
                <TableCell className="text-muted-foreground">
                  {formatCount(agent.waitingOnSignIn)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}

/** One group outside known jobs: its numbers, stopped agents per day, and breakdown. */
export function OutsidePanel({
  stop,
  period,
  now,
  embedded = false,
}: {
  stop: JourneyAlertOutsideStop;
  period: JourneyAlertPeriod;
  now: Date;
  embedded?: boolean;
}) {
  const title = outsideWords(stop.answer, stop.host);
  const points: TrendPoint[] = useMemo(
    () =>
      periodDays(period, now).map((day) => ({
        label: copy.dayLabel(day),
        values: {
          stopped: stop.perDay.find((one) => one.day === day)?.stopped ?? 0,
        },
      })),
    [stop.perDay, period, now],
  );
  const series: TrendSeries[] = useMemo(
    () => [
      {
        key: 'stopped',
        label: copy.perDayOutside,
        color: 1,
      },
    ],
    [],
  );

  const chartSection = (
    <section className="flex flex-col gap-2">
      <h3 className="text-xs text-muted-foreground">{copy.perDayOutside}</h3>
      {stop.stopped === 0 ? (
        <p className="text-sm text-muted-foreground">{copy.noneStopped}</p>
      ) : (
        <StackedColumnChart
          points={points}
          series={series}
          formatValue={formatChartCount}
          label={copy.chart(title)}
          showValuesOnHover
          showLegend={false}
          {...(period === '30d' ? { labelInterval: 4 } : {})}
        />
      )}
    </section>
  );

  // In the alert sheet, whose facts already say how many stopped and before.
  if (embedded) {
    return (
      <div className="flex min-w-0 flex-col gap-5">
        <StopInspector
          key={stop.stopId}
          stopId={stop.stopId}
          period={period}
          answers={[]}
          embedded
        />
        {chartSection}
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Card>
        <CardHeader>
          <CardTitle>
            <h2 className="break-words">{title}</h2>
          </CardTitle>
          <CardDescription>
            {copy.outsideMeta(stop.firstSeenAt)}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex min-w-0 flex-col gap-5">
          <div className="flex flex-wrap items-baseline gap-3">
            <Stat
              value={copy.stopped(stop.stopped)}
              strong
              label={
                isNewInPeriod(stop.firstSeenAt, period, now) ? (
                  <Badge variant="warning">{copy.newBadge}</Badge>
                ) : (
                  <Change
                    change={changeOf(stop.stopped, stop.previousStopped)}
                    rising="negative"
                  />
                )
              }
            />
          </div>
          {chartSection}
        </CardContent>
      </Card>
      <StopInspector
        key={stop.stopId}
        stopId={stop.stopId}
        period={period}
        answers={[]}
      />
    </div>
  );
}

function Count({
  value,
  previous,
  rising,
}: {
  value: number;
  previous: number;
  rising: Rising;
}) {
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <span className="font-medium tabular-nums">{formatCount(value)}</span>
      <Change change={changeOf(value, previous)} rising={rising} />
    </span>
  );
}
