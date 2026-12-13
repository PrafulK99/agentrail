'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import type {
  JourneyAlertAnswer,
  JourneyAlertJourneyStep,
  JourneyAlertPeriod,
  JourneyAlertReplay,
  JourneyAlertStopResponse,
} from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { Button } from '@agentrail/ui/components/button';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@agentrail/ui/components/card';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@agentrail/ui/components/table';
import { cn } from '@agentrail/ui/lib/utils';
import {
  useJourneyAlertStop,
  useJourneyAlertStopJourneys,
} from '../../api/journey-alerts/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure } from '../../lib/api-error-message';
import { routes } from '../../lib/routes';
import { AgentName } from './agent-name';
import { aboutLabel, tooltips } from '../../copy/tooltips';
import { alertsCopy as copy, answerWords, outsideWords } from './copy';
import { agentsBeside } from './model';

const i = copy.inspector;
const formatCount = (value: number) => value.toLocaleString('en-US');

type StopJourneysQuery = ReturnType<typeof useJourneyAlertStopJourneys>;

/**
 * One stop: the agents there (beside those that finished, for a job's stop),
 * proven and inferred, the most recent journey, every journey that stopped
 * there, and the replay.
 */
export function StopInspector({
  stopId,
  period,
  answers,
  embedded = false,
}: {
  stopId: string;
  period: JourneyAlertPeriod;
  /** A refused line's answers, or a did-not-continue line's tracked ones, from the page's own read. */
  answers: readonly JourneyAlertAnswer[];
  /** Render directly inside a Sheet without an outer Card wrapper. */
  embedded?: boolean;
}) {
  // Fetch the stop detail and its journeys page in parallel to avoid a waterfall.
  const stop = useJourneyAlertStop(stopId, period);
  const journeysQuery = useJourneyAlertStopJourneys(stopId, period);
  if (hasBlockingQueryError(stop))
    return (
      <RequestError
        error={stop.error}
        message={readFailure(stop.error, i.loadFailed)}
        retry={() => void stop.refetch()}
      />
    );
  if (stop.data === undefined) {
    const skeleton = (
      <div role="status" className="flex flex-col gap-3">
        <span className="sr-only">{i.loading}</span>
        <Skeleton aria-hidden="true" className="h-6 w-72" />
        <Skeleton aria-hidden="true" className="h-4 w-56" />
        <Skeleton aria-hidden="true" className="h-32 w-full" />
      </div>
    );
    return embedded ? (
      skeleton
    ) : (
      <Card>
        <CardContent>{skeleton}</CardContent>
      </Card>
    );
  }
  return (
    <>
      {stop.isError ? (
        <RequestError
          error={stop.error}
          message={readFailure(stop.error, i.refreshFailed)}
          presentation="refresh"
          retry={() => void stop.refetch()}
        />
      ) : null}
      <StopDetail
        stop={stop.data}
        journeysQuery={journeysQuery}
        refreshing={stop.isPlaceholderData || journeysQuery.isPlaceholderData}
        answers={answers}
        embedded={embedded}
      />
    </>
  );
}

function stopTitle(stop: JourneyAlertStopResponse) {
  if (stop.line !== null)
    return copy.lineTitle(
      stop.line,
      stop.stepTitle ?? stop.stepKey ?? '',
      stop.stopped,
    );
  if (stop.surface !== null && stop.answer !== null && stop.host !== null)
    return outsideWords(stop.answer, stop.host);
  return copy.stopped(stop.stopped);
}

function StopDetail({
  stop,
  journeysQuery,
  refreshing,
  answers,
  embedded,
}: {
  stop: JourneyAlertStopResponse;
  journeysQuery: StopJourneysQuery;
  refreshing: boolean;
  answers: readonly JourneyAlertAnswer[];
  embedded: boolean;
}) {
  const waiting = stop.line === 'waiting_on_sign_in';
  const body = (
    <div className="flex min-w-0 flex-col gap-5">
      {waiting ? (
        <p className="rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">
          {i.signInNote(stop.stepTitle ?? stop.stepKey ?? '')}
        </p>
      ) : null}
      {stop.outsideBreakdown !== null ? (
        <OutsideBreakdownSection breakdown={stop.outsideBreakdown} />
      ) : null}
      <div
        className={cn(
          'grid min-w-0 gap-5',
          embedded ? 'grid-cols-1' : '@2xl/inspector:grid-cols-2',
        )}
      >
        <div className="flex min-w-0 flex-col gap-5">
          {answers.length > 0 ? (
            <Section heading={i.answers}>
              <ul className="flex flex-col gap-0.5 text-sm">
                {answers.map(({ answer, count }) => (
                  <li key={answer} className="flex gap-2">
                    <span className="font-medium tabular-nums">
                      {formatCount(count)}
                    </span>
                    <span>{answerWords(answer)}</span>
                  </li>
                ))}
              </ul>
            </Section>
          ) : null}
          <Agents stop={stop} waiting={waiting} />
          <RecentJourney stop={stop} />
        </div>
        <div className="flex min-w-0 flex-col gap-5">
          {stop.kind === 'outside' ? (
            <Section heading={i.requests}>
              <StopJourneys query={journeysQuery} />
            </Section>
          ) : (
            <Section
              heading={embedded ? i.journeysLatest : i.journeys(stop.stopped)}
            >
              <StopJourneys query={journeysQuery} />
            </Section>
          )}
          <Section heading={copy.replay.heading} tip={tooltips.alerts.replay}>
            <Replay replay={stop.replay} />
          </Section>
          <Section heading={i.evidence}>
            <p className="flex items-center gap-1 text-sm">
              {copy.evidence(stop.proven, stop.inferred)}
              <InfoTip label={aboutLabel(copy.stepLinksTerm)}>
                {tooltips.stepLinks}
              </InfoTip>
            </p>
          </Section>
        </div>
      </div>
    </div>
  );

  if (embedded) {
    return (
      <div
        aria-busy={refreshing || undefined}
        className={cn(
          'flex min-w-0 flex-col gap-4',
          refreshing && 'opacity-60 transition-opacity',
        )}
      >
        {body}
      </div>
    );
  }

  return (
    <Card
      aria-busy={refreshing || undefined}
      className={cn(
        '@container/inspector',
        refreshing && 'opacity-60 transition-opacity',
      )}
    >
      <CardHeader>
        <CardTitle>
          <h2 className="break-words">{stopTitle(stop)}</h2>
        </CardTitle>
        <CardDescription>{i.firstSeen(stop.firstSeenAt)}</CardDescription>
      </CardHeader>
      <CardContent>{body}</CardContent>
    </Card>
  );
}

function OutsideBreakdownSection({
  breakdown,
}: {
  breakdown: NonNullable<JourneyAlertStopResponse['outsideBreakdown']>;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-md border bg-muted/30 p-3.5">
      <Section heading={i.outsideWhy}>
        <p className="text-sm text-foreground">{breakdown.summary}</p>
      </Section>
      {breakdown.topRequests.length > 0 ? (
        <Section heading={i.outsideTopRequests}>
          <ul className="flex flex-col gap-2">
            {breakdown.topRequests.map((item) => (
              <li
                key={item.request}
                className="flex flex-col gap-0.5 border-t border-border/60 pt-2 first:border-t-0 first:pt-0"
              >
                {/* Each request's count is in the sheet's Where agents stopped. */}
                <code className="font-mono text-xs break-all text-foreground">
                  {item.request}
                </code>
                <p className="text-xs text-muted-foreground">
                  {item.explanation}
                </p>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
    </div>
  );
}

function Section({
  heading,
  tip,
  children,
}: {
  heading: string;
  tip?: string;
  children: ReactNode;
}) {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3 className="flex items-center gap-1 text-xs font-medium text-muted-foreground">
        {heading}
        {tip === undefined ? null : (
          <InfoTip label={aboutLabel(heading)}>{tip}</InfoTip>
        )}
      </h3>
      {children}
    </section>
  );
}

/**
 * Who stopped here. For a job's stop, beside who finished the job, each with
 * a count: it says who stops, never why.
 */
function Agents({
  stop,
  waiting,
}: {
  stop: JourneyAlertStopResponse;
  waiting: boolean;
}) {
  const finished = stop.finishedAgents;
  const rows =
    finished === null
      ? stop.agents.map((agent) => ({ ...agent, stopped: agent.count }))
      : agentsBeside(stop.agents, finished);
  return (
    <Section heading={finished === null ? i.stoppedHere : i.beside(waiting)}>
      <Table aria-label={i.agentsLabel}>
        <TableHeader>
          <TableRow>
            <TableHead>{i.agent}</TableHead>
            <TableHead className="w-28">{i.stoppedColumn(waiting)}</TableHead>
            {finished === null ? null : (
              <TableHead className="w-24">{i.finishedColumn}</TableHead>
            )}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={`${row.name ?? ''}:${row.model ?? ''}`}>
              <TableCell className="whitespace-normal">
                <AgentName name={row.name} model={row.model} />
              </TableCell>
              <TableCell>{formatCount(row.stopped)}</TableCell>
              {'finished' in row ? (
                <TableCell>{formatCount(row.finished)}</TableCell>
              ) : null}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Section>
  );
}

function RecentJourney({ stop }: { stop: JourneyAlertStopResponse }) {
  return (
    <Section heading={i.mostRecent}>
      {stop.recentJourney === null ? (
        <p className="text-sm text-muted-foreground">{i.noRecent}</p>
      ) : (
        <>
          <p className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
            <span>{stop.recentJourney.agent ?? copy.unnamedAgent}</span>
            <Link
              href={routes.journey(stop.recentJourney.journeyId)}
              className="font-mono break-all text-foreground underline-offset-4 hover:underline"
            >
              {stop.recentJourney.journeyId}
            </Link>
            <span>{i.endedAt(stop.recentJourney.endedAt)}</span>
          </p>
          <ol className="flex list-decimal flex-col gap-1 pl-5 text-sm">
            {stop.recentJourney.steps.map((step, index) => (
              <JourneyStep key={`${step.at}:${String(index)}`} step={step} />
            ))}
          </ol>
        </>
      )}
    </Section>
  );
}

/**
 * The journeys that stopped here in the period, latest first, a page at a
 * time. Outside known jobs, each is its last failed request as a path
 * template; no job gives it words.
 */
function StopJourneys({ query }: { query: StopJourneysQuery }) {
  const journeys = query.data?.pages.flatMap((page) => page.items);
  return (
    <>
      {query.isError ? (
        <RequestError
          error={query.error}
          message={readFailure(query.error, i.journeysFailed)}
          retry={() => void query.refetch()}
        />
      ) : null}
      {journeys === undefined ? (
        query.isError ? null : (
          <div role="status">
            <span className="sr-only">{i.journeysLoading}</span>
            <Skeleton aria-hidden="true" className="h-16 w-full" />
          </div>
        )
      ) : journeys.length === 0 ? (
        <p className="text-sm text-muted-foreground">{i.noJourneys}</p>
      ) : (
        <ul className="flex flex-col gap-1 text-xs">
          {journeys.map((journey) => (
            <li
              key={journey.journeyId}
              className="flex flex-wrap items-baseline justify-between gap-x-3"
            >
              <Link
                href={routes.journey(journey.journeyId)}
                className="font-mono break-all underline-offset-4 hover:underline"
              >
                {journey.request ?? journey.journeyId}
              </Link>
              <span className="text-muted-foreground">
                {i.requestAt(journey.endedAt)}
              </span>
            </li>
          ))}
        </ul>
      )}
      {query.hasNextPage ? (
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          disabled={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          {i.moreJourneys}
        </Button>
      ) : null}
    </>
  );
}

function JourneyStep({ step }: { step: JourneyAlertJourneyStep }) {
  const raw =
    step.tool !== null
      ? i.tool(step.tool)
      : [step.method, `${step.host ?? ''}${step.path ?? ''}`]
          .filter((part) => part !== null && part !== '')
          .join(' ') || step.surface;
  return (
    <li>
      <span className="flex flex-wrap items-center gap-1.5">
        {step.jobStepTitle === null ? (
          <code className="font-mono text-xs break-all">{raw}</code>
        ) : (
          <span>{step.jobStepTitle}</span>
        )}
        {step.status === null ? null : (
          <code className="font-mono text-xs text-muted-foreground">
            {step.status}
          </code>
        )}
        {step.failed ? <Badge variant="error">{i.failed}</Badge> : null}
      </span>
    </li>
  );
}

/**
 * Where the stop's replay stands: not decided yet, not possible with its
 * reason, running, or judged: where the runs stopped, the failure kind, the
 * agent's own words and each run, or that it did not reproduce.
 */
function Replay({ replay }: { replay: JourneyAlertReplay | null }) {
  const r = copy.replay;
  if (replay === null)
    return <p className="text-sm text-muted-foreground">{r.undecided}</p>;
  if (replay.reason !== null)
    return (
      <p className="flex flex-wrap items-center gap-2 text-sm">
        <Badge variant="neutral">{r.noReplay}</Badge>
        <span>{r.reason(replay.reason)}</span>
      </p>
    );
  if (replay.state === 'running')
    return <Badge variant="neutral">{r.running}</Badge>;
  const explanation = replay.explanation;
  const reproduced = replay.state === 'explained';
  return (
    <div className="flex flex-col gap-2 text-sm">
      <p className="flex flex-wrap items-center gap-2">
        <Badge variant={reproduced ? 'success' : 'neutral'}>
          {reproduced ? r.finished : r.notReproduced}
        </Badge>
        {explanation === null ? null : reproduced ? (
          <span className="text-muted-foreground">
            {r.runsStopped(
              explanation.stopped.length,
              explanation.runIds.length,
            )}
          </span>
        ) : (
          <span className="text-muted-foreground">{r.notReproducedNote}</span>
        )}
      </p>
      {explanation === null ? null : (
        <>
          {explanation.stopped.length > 0 ? (
            <ul className="flex flex-col gap-2">
              {explanation.stopped.map((run) => (
                <li key={run.runId} className="flex flex-col gap-0.5">
                  <span>{r.stoppedAt(run.stepTitle)}</span>
                  {run.failureKind === null ? null : (
                    <span className="text-muted-foreground">
                      {r.failureKind(run.failureKind)}
                    </span>
                  )}
                  {run.quote === null ? null : (
                    <blockquote className="border-l-2 pl-3 text-muted-foreground italic">
                      {r.quote(run.quote)}
                    </blockquote>
                  )}
                </li>
              ))}
            </ul>
          ) : null}
          <p className="flex flex-wrap gap-2">
            {explanation.runIds.map((runId, index) => (
              <Button key={runId} asChild variant="outline" size="sm">
                <Link href={routes.execution(runId)}>
                  {r.openRun(index + 1)}
                </Link>
              </Button>
            ))}
          </p>
        </>
      )}
    </div>
  );
}
