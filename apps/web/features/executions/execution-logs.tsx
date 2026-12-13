'use client';

import { useEffect, useRef, useState } from 'react';
import type {
  SimulationRunHeader,
  SimulationSessionCounts,
} from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { Button } from '@agentrail/ui/components/button';
import { FilterChip } from '@agentrail/ui/components/filter-chip';
import { MetaSeparator } from '@agentrail/ui/components/meta-separator';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@agentrail/ui/components/popover';
import {
  SegmentedControl,
  SegmentedControlItem,
} from '@agentrail/ui/components/segmented-control';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import {
  Transcript,
  TranscriptBanner,
  TranscriptCursor,
  TranscriptPrompt,
  TranscriptTitleBar,
  TranscriptWindow,
} from '@agentrail/ui/components/transcript';
import {
  useRunLogPages,
  useWholeRunNetwork,
} from '../../api/simulations/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { LoadMore } from '../../components/feedback/load-more';
import { RequestError } from '../../components/feedback/request-error';
import { ModelName } from '../../components/named-logo';
import { AgentLogo } from '../simulations/agent-logo';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { executionCopy, executionDetailCopy as copy } from './copy';
import { ExecutionTranscript } from './execution-transcript';
import { repositoryName } from './format';
import { reachStep } from './reach-step';
import { readFailure } from '../../lib/api-error-message';

/**
 * The record, rendered by the API, read in the agent's terminal. `kinds`
 * absent is the focused view; the counts cover the whole attempt whatever is
 * shown, so the chips never move as a reader pages. `network` on places the
 * attempt's network record among the rows, read whole first.
 */
export function ExecutionLogs({
  header,
  attempt,
  kinds,
  onKindsChange,
  network,
  onNetworkChange,
  step,
}: {
  header: SimulationRunHeader;
  attempt: number | undefined;
  kinds: readonly string[] | undefined;
  onKindsChange: (kinds: readonly string[] | undefined) => void;
  network: boolean;
  onNetworkChange: (shown: boolean) => void;
  // A step a link named: the log reads on until it is loaded, then shows it.
  step?: number | undefined;
}) {
  const pages = useRunLogPages(header.runId, attempt, kinds);
  const end = useLoadOnReach(pages);
  const scrollback = useReachStep(pages, attempt, step);
  const record = useWholeRunNetwork(header.runId, attempt, network);
  if (pages.isPending) return <LogsLoading />;
  const loaded = pages.data?.pages ?? [];
  const [first] = loaded;
  if (hasBlockingQueryError(pages) || !first)
    return (
      <RequestError
        error={pages.error}
        message={readFailure(pages.error, copy.logsUnavailable)}
        presentation="blocking"
        retry={() => void pages.refetch()}
      />
    );
  if ('unavailable' in first)
    return (
      <p className="text-[13px] text-muted-foreground">{first.unavailable}</p>
    );
  const rows = loaded.flatMap((page) => page.rows);
  // Every page lists the whole attempt's damaged lines, so one page says all.
  const damaged = first.damagedLines.length;
  const project = header.repository
    ? repositoryName(header.repository.url)
    : executionCopy.emptyProject;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
      <div className="flex shrink-0 items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          {copy.entries(first.counts.all)}
        </p>
        <Popover>
          <PopoverTrigger asChild>
            <Button type="button" size="sm" variant="outline">
              {copy.filter}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-80">
            <KindFilter
              counts={first.counts}
              kinds={kinds}
              onChange={onKindsChange}
              network={network}
              networkTotal={networkTotal(record)}
              onNetworkChange={onNetworkChange}
            />
          </PopoverContent>
        </Popover>
      </div>
      <NetworkNotice shown={network} record={record} />
      {pages.isError ? (
        <RequestError
          error={pages.error}
          message={readFailure(pages.error, copy.logsUnavailable)}
          presentation="refresh"
          retry={() => void pages.refetch()}
        />
      ) : null}
      {damaged > 0 ? (
        <Badge variant="warning">{copy.damaged(damaged)}</Badge>
      ) : null}
      <TranscriptWindow className="h-[72vh]">
        <TranscriptTitleBar>
          {copy.terminalTitle(header.agent, project)}
        </TranscriptTitleBar>
        {/* Another run, attempt or set of kinds is another listing, read
            from its top even when it was already loaded. */}
        <Transcript
          ref={scrollback}
          key={`${header.runId}:${String(attempt)}:${kinds?.join(',') ?? ''}:${String(network)}`}
          aria-label={copy.scrollback}
          aria-busy={pages.isPlaceholderData}
          className={pages.isPlaceholderData ? 'opacity-60' : undefined}
        >
          <TranscriptBanner
            icon={
              <AgentLogo
                agent={header.agent}
                provider={header.provider}
                className="size-10"
              />
            }
            title={header.agent}
          >
            <ModelName model={header.model} provider={header.provider} />
            <MetaSeparator />
            <span className="min-w-0 truncate">{project}</span>
          </TranscriptBanner>
          <TranscriptPrompt>{header.promptText}</TranscriptPrompt>
          {rows.length === 0 ? (
            <p className="text-muted-foreground">{copy.noRows}</p>
          ) : (
            <ExecutionTranscript
              runId={header.runId}
              attempt={attempt}
              rows={rows}
              {...transcriptNetwork(network, record, !pages.hasNextPage)}
            />
          )}
          {pages.hasNextPage ? (
            <div ref={end}>
              <LoadMore
                hasNextPage={pages.hasNextPage}
                isFetchingNextPage={pages.isFetchingNextPage}
                fetchNextPage={pages.fetchNextPage}
                label={copy.moreLogs}
                loadingLabel={copy.loadingMoreLogs}
              />
            </div>
          ) : (
            <TranscriptCursor />
          )}
        </Transcript>
      </TranscriptWindow>
    </div>
  );
}

// The scrollback runs on as a terminal's does: the next page loads when the
// end of what is loaded scrolls into view. A page that failed to load waits
// for Load more, and rows kept from other kinds never page on.
// Reads on until the step is loaded, then scrolls it into view once, as the
// reader asked for it; a later step link scrolls again.
function useReachStep(
  pages: ReturnType<typeof useRunLogPages>,
  attempt: number | undefined,
  step: number | undefined,
) {
  const [element, setElement] = useState<HTMLElement | null>(null);
  // The step last brought into view, with its attempt: the same step number
  // in another attempt's log is another line, still to be reached.
  const shownStep = useRef<string | undefined>(undefined);
  const shown =
    step === undefined ? undefined : `${String(attempt)}:${String(step)}`;
  const loaded = pages.data?.pages ?? [];
  const loadedSeqs = loaded.flatMap((page) =>
    'rows' in page ? page.rows.map((row) => row.seq) : [],
  );
  const next = reachStep({
    step,
    loadedSeqs,
    hasNextPage: pages.hasNextPage,
  });
  const { fetchNextPage } = pages;
  // As loading on reaching the end: a page that failed waits for the
  // person's retry rather than being asked for again at once, forever.
  const ready =
    !pages.isFetchingNextPage &&
    !pages.isFetchNextPageError &&
    !pages.isPlaceholderData;
  useEffect(() => {
    if (next.kind === 'fetch' && ready) void fetchNextPage();
  }, [next.kind, ready, fetchNextPage]);
  const target = next.kind === 'scroll' ? next.seq : undefined;
  useEffect(() => {
    if (target === undefined || !element || shownStep.current === shown) return;
    const marker = element.querySelector(`[data-seq="${String(target)}"]`);
    if (!(marker instanceof HTMLElement)) return;
    const reduce = window.matchMedia(
      '(prefers-reduced-motion: reduce)',
    ).matches;
    // Scroll the terminal's own scrollback. scrollIntoView would also move
    // the page, which carries the window out of view.
    const delta =
      marker.getBoundingClientRect().top - element.getBoundingClientRect().top;
    element.scrollTo({
      top: element.scrollTop + delta,
      behavior: reduce ? 'auto' : 'smooth',
    });
    shownStep.current = shown;
  }, [target, element, shown]);
  return setElement;
}

function useLoadOnReach(pages: ReturnType<typeof useRunLogPages>) {
  const [end, setEnd] = useState<HTMLElement | null>(null);
  const { fetchNextPage } = pages;
  const ready =
    pages.hasNextPage &&
    !pages.isFetchingNextPage &&
    !pages.isFetchNextPageError &&
    !pages.isPlaceholderData;
  useEffect(() => {
    if (!end || !ready) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) void fetchNextPage();
    });
    observer.observe(end);
    return () => observer.disconnect();
  }, [end, ready, fetchNextPage]);
  return setEnd;
}

type NetworkRecord = ReturnType<typeof useWholeRunNetwork>;

// Where the network record stands, when it was asked for: being read, not
// recorded, not read, or read with a later reading that failed.
function NetworkNotice({
  shown,
  record,
}: {
  shown: boolean;
  record: NetworkRecord;
}) {
  if (!shown) return null;
  switch (record.kind) {
    case 'loading':
      return (
        <div role="status">
          <span className="sr-only">{copy.loadingNetwork}</span>
          <Skeleton aria-hidden="true" className="h-4 w-56" />
        </div>
      );
    case 'unavailable':
      return (
        <p className="text-[13px] text-muted-foreground">{record.reason}</p>
      );
    case 'failed':
      return (
        <RequestError
          error={record.error}
          presentation="refresh"
          retry={record.retry}
        />
      );
    case 'read':
      // What was read stays placed; reading it again failed.
      return record.refreshError ? (
        <RequestError
          error={record.refreshError}
          presentation="refresh"
          retry={record.retry}
        />
      ) : null;
  }
}

// How many network rows the chip counts, once all are read.
function networkTotal(record: NetworkRecord) {
  return record.kind === 'read' ? record.rows.length : null;
}

// What the transcript is given to place: only a record read whole.
function transcriptNetwork(
  shown: boolean,
  record: NetworkRecord,
  logComplete: boolean,
) {
  return shown && record.kind === 'read'
    ? { network: { rows: record.rows, logComplete } }
    : {};
}

function LogsLoading() {
  return (
    <div role="status" className="flex min-h-0 flex-1 flex-col gap-3">
      <span className="sr-only">{copy.loadingLogs}</span>
      <Skeleton aria-hidden="true" className="h-7 w-80 shrink-0" />
      <Skeleton aria-hidden="true" className="h-[72vh]" />
    </div>
  );
}

// Focus or all, then one chip per kind. A kind the API never looked for is
// shown with its reason and cannot be chosen: nothing of it was recorded,
// which is not the same as none.
function KindFilter({
  counts,
  kinds,
  onChange,
  network,
  networkTotal,
  onNetworkChange,
}: {
  counts: SimulationSessionCounts;
  kinds: readonly string[] | undefined;
  onChange: (kinds: readonly string[] | undefined) => void;
  network: boolean;
  networkTotal: number | null;
  onNetworkChange: (shown: boolean) => void;
}) {
  const available = counts.kinds
    .filter((one) => one.unavailable === undefined)
    .map((one) => one.kind);
  const focus = counts.kinds
    .filter((one) => one.inFocus)
    .map((one) => one.kind);
  const shown = new Set(kinds ?? focus);
  function choose(next: ReadonlySet<string>) {
    const ordered = available.filter((kind) => next.has(kind));
    // The focused set is the default view, so it leaves the URL.
    onChange(sameKinds(ordered, focus) ? undefined : ordered);
  }
  const view =
    kinds === undefined ? 'focus' : sameKinds(kinds, available) ? 'all' : '';
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <SegmentedControl
        aria-label={copy.logView}
        value={view}
        onValueChange={(next) =>
          choose(new Set(next === 'all' ? available : focus))
        }
      >
        <SegmentedControlItem value="focus">
          {copy.focus} {counts.focus}
        </SegmentedControlItem>
        <SegmentedControlItem value="all">
          {copy.all} {counts.all}
        </SegmentedControlItem>
      </SegmentedControl>
      <InfoTip label={copy.logViewAbout}>
        <span className="block">
          {copy.focus}: {copy.focusHint}
        </span>
        <span className="block">
          {copy.all}: {copy.allHint}
        </span>
      </InfoTip>
      <div
        role="group"
        aria-label={copy.showKinds}
        className="flex flex-wrap items-center gap-1.5"
      >
        {counts.kinds.map((one) => (
          <FilterChip
            key={one.kind}
            pressed={shown.has(one.kind)}
            disabled={one.unavailable !== undefined}
            {...(one.unavailable === undefined
              ? {}
              : { reason: one.unavailable })}
            {...(one.count === null ? {} : { count: one.count })}
            onPressedChange={(pressed) => {
              const next = new Set(shown);
              if (pressed) next.add(one.kind);
              else next.delete(one.kind);
              choose(next);
            }}
          >
            {one.kind}
          </FilterChip>
        ))}
        {/* Not one of the log's kinds: the network record is read beside
            it, and is off unless a reader turns it on. */}
        <FilterChip
          pressed={network}
          title={copy.networkChipHint}
          onPressedChange={onNetworkChange}
          {...(networkTotal === null ? {} : { count: networkTotal })}
        >
          {copy.networkChip}
        </FilterChip>
      </div>
    </div>
  );
}

function sameKinds(one: readonly string[], other: readonly string[]) {
  return (
    one.length === other.length && one.every((kind) => other.includes(kind))
  );
}
