'use client';

import { useMemo } from 'react';
import type { LucideIcon } from 'lucide-react';
import {
  ArrowRight,
  Clock,
  File,
  FileText,
  Globe,
  Route,
  Terminal,
  Undo2,
} from 'lucide-react';
import type {
  SimulationDiffResponse,
  SimulationRunResults,
} from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { Button } from '@agentrail/ui/components/button';
import { StatusPill } from '@agentrail/ui/components/status-pill';
import {
  Alert,
  AlertTitle,
  AlertDescription,
} from '@agentrail/ui/components/alert';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { cn } from '@agentrail/ui/lib/utils';
import {
  useRunDiff,
  useRunJourney,
  useRunLogPages,
  useRunNetworkPages,
  useRunResults,
} from '../../api/simulations/queries';
import { PageLoading } from '../../components/feedback/page-loading';
import { RequestError } from '../../components/feedback/request-error';
import { hasBlockingQueryError } from '../../api/query-state';
import { readFailure } from '../../lib/api-error-message';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { tooltips } from '../../copy/tooltips';
import {
  executionDetailCopy,
  executionResultsCopy as copy,
  journeyCopy,
} from './copy';
import { JudgedResult } from './judged-result';
import { secondsLabel } from './format';
import { journeyReport } from './journey-report';
import { contactedHosts, sitesByReceived } from './network-summary';

type Section = SimulationRunResults['sections'][number];
type Tab = 'journey' | 'logs' | 'files' | 'network';

const NO_CHOICE = new Set([
  'Asked a question',
  'Listed products without choosing',
  'No answer',
  'Undetermined',
  'Unavailable',
]);

export function ExecutionResults({
  runId,
  attempt,
  agent,
  stoppedCause,
  tokens,
  duration,
  onOpenEvidence,
  onOpenTab,
}: {
  runId: string;
  attempt: number | undefined;
  agent: string;
  stoppedCause: string | null;
  tokens: string | null;
  duration: string | null;
  onOpenEvidence: (seq: number) => void;
  onOpenTab: (tab: Tab) => void;
}) {
  const query = useRunResults(runId, attempt);
  if (query.isPending)
    return <PageLoading label={copy.loading} presentation="summary" />;
  if (hasBlockingQueryError(query) || !query.data)
    return (
      <RequestError
        error={query.error}
        message={readFailure(query.error, copy.unavailable)}
        presentation="blocking"
        retry={() => void query.refetch()}
      />
    );
  const results = query.data;
  const hasSummary = results.judgingStatus !== null || results.askType !== null;
  return (
    <div className="flex flex-col gap-4">
      {query.isError ? (
        <RequestError
          error={query.error}
          message={readFailure(query.error, copy.unavailable)}
          presentation="refresh"
          retry={() => void query.refetch()}
        />
      ) : null}
      {hasSummary ? (
        <JudgedResult
          results={results}
          tokens={tokens}
          duration={duration}
          stoppedCause={stoppedCause}
          onOpenLog={(seq) => {
            if (seq === null) onOpenTab('logs');
            else onOpenEvidence(seq);
          }}
        />
      ) : null}
      <ResultAlerts results={results} />
      {!hasSummary ? (
        <ResultSummary
          runId={runId}
          attempt={attempt}
          agent={agent}
          results={results}
          stoppedCause={stoppedCause}
          onOpenEvidence={onOpenEvidence}
          onOpenTab={onOpenTab}
        />
      ) : null}
    </div>
  );
}

function ResultAlerts({ results }: { results: SimulationRunResults }) {
  const evaluationFailed =
    results.judgingStatus === 'failed' ||
    results.state === 'failed' ||
    results.sections.some((section) => section.state === 'failed');
  return (
    <>
      {evaluationFailed ? (
        <Alert variant="warning">
          <AlertTitle>{copy.evaluationFailure}</AlertTitle>
          <AlertDescription>{copy.evaluationFailureHint}</AlertDescription>
        </Alert>
      ) : null}
      {results.cause ? (
        <Alert>
          <AlertDescription>{results.cause}</AlertDescription>
        </Alert>
      ) : null}
      {results.attempt === null ? (
        <Alert>
          <AlertDescription>{copy.notStarted}</AlertDescription>
        </Alert>
      ) : null}
      {results.judgingStatus === null && results.recordComplete !== true ? (
        <Alert>
          <AlertDescription>
            {results.recordComplete === false
              ? copy.incomplete
              : copy.unknownRecord}
          </AlertDescription>
        </Alert>
      ) : null}
    </>
  );
}

function judged(results: SimulationRunResults, kind: Section['kind']) {
  return results.sections.find(
    (section) => section.kind === kind && section.state === 'judged',
  );
}

function ResultSummary({
  runId,
  attempt,
  agent,
  results,
  stoppedCause,
  onOpenEvidence,
  onOpenTab,
}: {
  runId: string;
  attempt: number | undefined;
  agent: string;
  results: SimulationRunResults;
  stoppedCause: string | null;
  onOpenEvidence: (seq: number) => void;
  onOpenTab: (tab: Tab) => void;
}) {
  const choice = judged(results, 'final_choice');
  const outcome = judged(results, 'outcome');
  const steps = judged(results, 'step_reached');
  const mentioned = judged(results, 'mentioned');
  const searches = judged(results, 'searches_before_answer');
  const pages = judged(results, 'pages_before_answer');
  const picked = choice?.items[0];
  const preference = choice !== undefined;
  const named =
    mentioned?.items.filter(
      (item) => item.value === copy.yes && item.subject !== null,
    ) ?? [];
  const chose =
    preference && picked !== undefined && !NO_CHOICE.has(picked.value);
  return (
    <div className="flex flex-col gap-4">
      <section className="flex flex-col gap-2.5 rounded-md border border-[var(--color-border-menu)] bg-card p-4">
        <h2 className="flex items-center gap-1 text-[11px] font-semibold text-[var(--color-icon-secondary)] uppercase">
          {copy.title}
          <InfoTip label={copy.verdictLabel}>{tooltips.run.verdict}</InfoTip>
        </h2>
        <p className="flex items-center gap-1 text-[17px] leading-normal font-medium text-foreground">
          {headline({
            agent,
            picked,
            outcome,
            steps,
            stoppedCause,
          })}
          {picked === undefined && steps !== undefined ? (
            <InfoTip label={copy.stepsReachedLabel}>
              {tooltips.run.stepsReached}
            </InfoTip>
          ) : null}
        </p>
        <ResultMarks picked={chose ? picked : undefined} named={named} />
        <Answer agent={agent} picked={picked} onOpenEvidence={onOpenEvidence} />
      </section>
      <section className="divide-y divide-[var(--color-border-subtle)] overflow-hidden rounded-md border border-[var(--color-border-menu)] bg-card">
        {preference ? (
          <PreferenceCards
            runId={runId}
            attempt={attempt}
            picked={picked?.value}
            mentioned={mentioned}
            searches={searches}
            pages={pages}
          />
        ) : null}
        <JourneyStrip runId={runId} attempt={attempt} onOpenTab={onOpenTab} />
        <RecordCards runId={runId} attempt={attempt} onOpenTab={onOpenTab} />
      </section>
    </div>
  );
}

function ResultMarks({
  picked,
  named,
}: {
  picked: Section['items'][number] | undefined;
  named: Section['items'];
}) {
  if (picked === undefined && named.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {picked === undefined ? null : (
        <StatusPill tone="error" className="h-[22px] px-2">
          {copy.picked(picked.value)}
        </StatusPill>
      )}
      {named.length === 0 ? null : (
        <>
          <span
            aria-hidden="true"
            className="h-4 w-px bg-[var(--color-border-button)]"
          />
          <span className="text-xs text-[var(--color-icon-secondary)]">
            {copy.mentioned}
          </span>
          {named.map((item) => (
            <Badge
              key={item.subject}
              variant={item.subject === picked?.value ? 'warning' : 'success'}
              className="h-[22px] px-2 text-xs"
            >
              {item.subject}
            </Badge>
          ))}
        </>
      )}
    </div>
  );
}

function Answer({
  agent,
  picked,
  onOpenEvidence,
}: {
  agent: string;
  picked: Section['items'][number] | undefined;
  onOpenEvidence: (seq: number) => void;
}) {
  if (picked === undefined || picked.evidence === null) return null;
  const quote = picked.evidence;
  const seq = picked.seq;
  return (
    <>
      <div className="h-px bg-[var(--color-border-subtle)]" />
      <p className="text-xs text-[var(--color-icon-secondary)]">
        {copy.answer(agent)}
      </p>
      <p className="text-sm text-[var(--color-text-muted-strong)]">“{quote}”</p>
      {seq === null ? null : (
        <ViewLink onClick={() => onOpenEvidence(seq)}>
          {copy.openEvidence(seq)}
        </ViewLink>
      )}
    </>
  );
}

function headline({
  agent,
  picked,
  outcome,
  steps,
  stoppedCause,
}: {
  agent: string;
  picked: Section['items'][number] | undefined;
  outcome: Section | undefined;
  steps: Section | undefined;
  stoppedCause: string | null;
}) {
  if (picked && !NO_CHOICE.has(picked.value))
    return copy.chose(agent, picked.value);
  if (picked) return picked.value;
  if (steps) {
    const reached = steps.items.filter(
      (item) => item.value === copy.yes,
    ).length;
    const line = copy.stepsReached(reached, steps.items.length);
    const completion = outcome?.items[0]?.value;
    return completion ? `${completion}. ${line}` : line;
  }
  if (outcome?.items[0]) return outcome.items[0].value;
  if (stoppedCause) return stoppedCause;
  return copy.passStates.not_judged;
}

function PreferenceCards({
  runId,
  attempt,
  picked,
  mentioned,
  searches,
  pages,
}: {
  runId: string;
  attempt: number | undefined;
  picked: string | undefined;
  mentioned: Section | undefined;
  searches: Section | undefined;
  pages: Section | undefined;
}) {
  const journey = useRunJourney(runId, attempt, true);
  const report = useMemo(
    () =>
      journey.data && !('unavailable' in journey.data)
        ? journeyReport(journey.data)
        : undefined,
    [journey.data],
  );
  const named =
    mentioned?.items.filter((item) => item.value === copy.yes) ?? [];
  const mention = mentionOf(mentioned, named, picked);
  const searchCount = numberOf(searches);
  const pageCount = numberOf(pages);
  const went = report?.returns.length;
  return (
    <div className="flex flex-col sm:flex-row sm:divide-x sm:divide-[var(--color-border-subtle)]">
      <Stat
        icon={Clock}
        label={mention.label}
        value={mention.value}
        caption={mention.caption}
        tone={mention.tone}
      />
      <Stat
        icon={FileText}
        label={copy.sourcesRead}
        value={pageCount === undefined ? '—' : String(pageCount)}
        caption={
          searchCount === undefined
            ? undefined
            : copy.searchesBefore(searchCount)
        }
      />
      <Stat
        icon={Undo2}
        label={copy.wentBack}
        value={went === undefined ? '—' : String(went)}
        caption={wentCaption(went)}
      />
    </div>
  );
}

function mentionOf(
  mentioned: Section | undefined,
  named: Section['items'],
  picked: string | undefined,
) {
  const others = named.filter((item) => item.subject !== picked);
  const focus = others[0] ?? named[0];
  const value = mentioned
    ? named.length > 0
      ? copy.mentioned
      : copy.notMentioned
    : undefined;
  const caption =
    focus !== undefined && focus.subject !== picked && picked !== undefined
      ? copy.namedNotChosen
      : named.length === 0 && mentioned
        ? copy.neverCameUp
        : named
            .map((item) => item.subject)
            .filter((name) => name !== null)
            .join(', ');
  return {
    label: focus?.subject ?? copy.mentioned,
    value: value ?? '—',
    caption,
    tone:
      value === copy.mentioned
        ? ('cited' as const)
        : value === copy.notMentioned
          ? ('danger' as const)
          : ('default' as const),
  };
}

function wentCaption(went: number | undefined) {
  if (went === undefined) return undefined;
  return went === 0 ? copy.wentStraight : copy.returnedEarlier;
}

function numberOf(section: Section | undefined) {
  const value = section?.items[0]?.value;
  if (value === undefined) return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : undefined;
}

function Stat({
  icon: Icon,
  label,
  value,
  caption,
  tone = 'default',
}: {
  icon: LucideIcon;
  label: string;
  value: string;
  caption?: string | undefined;
  tone?: 'default' | 'cited' | 'danger';
}) {
  return (
    <div className="flex flex-1 flex-col gap-1.5 border-t border-[var(--color-border-subtle)] p-5 first:border-t-0 sm:border-t-0">
      <p className="flex items-center gap-2 text-[13px] font-medium text-[var(--color-text-muted-strong)]">
        <Icon aria-hidden="true" className="size-4" />
        {label}
      </p>
      <p
        className={cn(
          'text-[26px] leading-8 font-semibold',
          tone === 'cited' && 'text-[var(--dot-warning)]',
          tone === 'danger' && 'text-destructive',
        )}
      >
        {value}
      </p>
      {caption ? (
        <p className="text-xs text-[var(--color-icon-secondary)]">{caption}</p>
      ) : null}
    </div>
  );
}

function JourneyStrip({
  runId,
  attempt,
  onOpenTab,
}: {
  runId: string;
  attempt: number | undefined;
  onOpenTab: (tab: Tab) => void;
}) {
  const journey = useRunJourney(runId, attempt, true);
  if (journey.isPending)
    return <Skeleton aria-hidden="true" className="m-5 h-16" />;
  if (!journey.data || 'unavailable' in journey.data) return null;
  const phases = journey.data.stages.filter(
    (stage) => stage.state === 'reached',
  );
  return (
    <div className="flex flex-col gap-3 p-5">
      <div className="flex items-center gap-2">
        <Route
          aria-hidden="true"
          className="size-4 text-[var(--color-text-muted-strong)]"
        />
        <span className="text-[13px] font-medium text-[var(--color-text-muted-strong)]">
          {executionDetailCopy.tabs.journey}
        </span>
        <span className="text-[13px] font-semibold text-foreground">
          {journeyCopy.stepsIn(
            journey.data.steps,
            secondsLabel(journey.data.seconds),
          )}
        </span>
        <ViewLink className="ml-auto" onClick={() => onOpenTab('journey')}>
          {executionDetailCopy.viewJourney}
        </ViewLink>
      </div>
      {phases.length > 0 ? (
        <div className="flex gap-1.5 overflow-x-auto">
          {phases.map((stage, index) => (
            <div
              key={stage.stage}
              className="flex min-w-max flex-col gap-1.5"
              style={{ flex: `${Math.max(stage.seconds, 1)} 1 0` }}
            >
              <div
                className={cn(
                  'h-1 w-full rounded-sm',
                  barTone(index, phases.length),
                )}
              />
              <div className="flex items-baseline gap-1.5 text-xs whitespace-nowrap">
                <span className="font-medium text-foreground">
                  {journeyCopy.shortStages[stage.stage]}
                </span>
                <span className="shrink-0 text-[var(--color-icon-secondary)]">
                  {secondsLabel(stage.seconds)}
                </span>
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function barTone(index: number, count: number) {
  if (index === 0) return 'bg-[var(--color-text-primary)]';
  if (index === count - 1) return 'bg-[var(--color-icon-secondary)]';
  return 'bg-[var(--color-text-muted-strong)]';
}

function RecordCards({
  runId,
  attempt,
  onOpenTab,
}: {
  runId: string;
  attempt: number | undefined;
  onOpenTab: (tab: Tab) => void;
}) {
  const diff = useRunDiff(runId, attempt, true);
  const logs = useRunLogPages(runId, attempt, undefined);
  const network = useRunNetworkPages(runId, attempt);
  const logPage = logs.data?.pages[0];
  const counts = logPage && 'counts' in logPage ? logPage.counts : null;
  const rows = (network.data?.pages ?? []).flatMap((page) =>
    'unavailable' in page ? [] : page.rows,
  );
  const files = fileCount(diff.data);
  const hosts = hostCount(network.data?.pages ?? [], rows);
  return (
    <div className="flex flex-col sm:flex-row sm:divide-x sm:divide-[var(--color-border-subtle)]">
      <Jump
        icon={File}
        label={executionDetailCopy.tabs.files}
        value={fileValue(files)}
        caption={fileCaption(diff.data, files)}
        action={executionDetailCopy.viewFiles}
        onOpen={() => onOpenTab('files')}
      />
      <Jump
        icon={Terminal}
        label={executionDetailCopy.tabs.logs}
        value={logValue(counts)}
        caption={logCaption(counts)}
        action={executionDetailCopy.viewLog}
        onOpen={() => onOpenTab('logs')}
      />
      <Jump
        icon={Globe}
        label={executionDetailCopy.tabs.network}
        value={hosts === undefined ? '—' : executionDetailCopy.sites(hosts)}
        caption={networkCaption(hosts, rows)}
        action={executionDetailCopy.viewNetwork}
        onOpen={() => onOpenTab('network')}
      />
    </div>
  );
}

function fileCount(diff: SimulationDiffResponse | undefined) {
  if (!diff) return undefined;
  return diff.files.length;
}

function fileCaption(
  diff: SimulationDiffResponse | undefined,
  files: number | undefined,
) {
  if (diff?.unavailable !== undefined) return diff.unavailable;
  if (files === 0) return executionDetailCopy.filesUntouched;
  return undefined;
}

function logValue(counts: { all: number } | null) {
  if (!counts) return '—';
  return executionDetailCopy.entries(counts.all);
}

function logCaption(
  counts: {
    kinds: { kind: string; count: number | null }[];
  } | null,
) {
  if (!counts) return undefined;
  return executionDetailCopy.kindBreakdown(
    counts.kinds.flatMap((kind) =>
      kind.count ? [executionDetailCopy.logKind(kind.kind, kind.count)] : [],
    ),
  );
}

function networkCaption(
  hosts: number | undefined,
  rows: Parameters<typeof sitesByReceived>[0],
) {
  if (hosts === undefined) return undefined;
  const received = rows.reduce(
    (sum, row) => sum + ('received' in row ? row.received : 0),
    0,
  );
  const top = sitesByReceived(rows)[0];
  if (top && top.received > 0) {
    return executionDetailCopy.receivedMost(bytes(received), top.host);
  }
  return executionDetailCopy.receivedAmount(bytes(received));
}

function hostCount(
  pages: readonly ({ unavailable: string } | { rows: unknown[] })[],
  rows: Parameters<typeof contactedHosts>[0],
) {
  const first = pages[0];
  if (!first || 'unavailable' in first) return undefined;
  return contactedHosts(rows);
}

function fileValue(files: number | undefined) {
  if (files === undefined) return '—';
  if (files === 0) return executionDetailCopy.filesNone;
  return String(files);
}

function bytes(value: number) {
  if (value < 1024) return `${String(value)}B`;
  const kilobytes = value / 1024;
  if (kilobytes < 1024) return `${String(Math.round(kilobytes))}KB`;
  const megabytes = kilobytes / 1024;
  return `${megabytes >= 10 ? String(Math.round(megabytes)) : megabytes.toFixed(1)}MB`;
}

function Jump({
  icon: Icon,
  label,
  value,
  caption,
  action,
  onOpen,
}: {
  icon: LucideIcon;
  label: string;
  value: string;
  caption?: string | undefined;
  action: string;
  onOpen: () => void;
}) {
  return (
    <div className="flex flex-1 flex-col gap-1 border-t border-[var(--color-border-subtle)] p-5 first:border-t-0 sm:border-t-0">
      <div className="flex items-center gap-2">
        <p className="flex min-w-0 items-center gap-2 text-[13px] font-medium text-[var(--color-text-muted-strong)]">
          <Icon aria-hidden="true" className="size-4 shrink-0" />
          {label}
        </p>
        <ViewLink className="ml-auto shrink-0 self-center" onClick={onOpen}>
          {action}
        </ViewLink>
      </div>
      <p className="text-[22px] leading-[30px] font-semibold">{value}</p>
      {caption ? (
        <p className="text-xs text-[var(--color-icon-secondary)]">{caption}</p>
      ) : null}
    </div>
  );
}

function ViewLink({
  children,
  onClick,
  className,
}: {
  children: string;
  onClick: () => void;
  className?: string;
}) {
  return (
    <Button
      variant="link"
      size="sm"
      className={cn(
        'h-auto gap-1 self-start px-0 text-[13px] font-medium text-foreground no-underline hover:no-underline',
        className,
      )}
      onClick={onClick}
    >
      {children}
      <ArrowRight aria-hidden="true" className="size-3.5" />
    </Button>
  );
}
