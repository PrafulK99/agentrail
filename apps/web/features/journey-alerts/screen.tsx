'use client';

import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Circle } from 'lucide-react';
import {
  JOURNEY_ALERT_PERIODS,
  SEARCH_TEXT_MAX_LENGTH,
  journeyAlertPeriodSchema,
  type JourneyAlertPeriod,
  type JourneyAlertsTableResponse,
  type JourneyAlertTableRow,
} from '@agentrail/contracts';
import { ActiveFilterChip } from '@agentrail/ui/components/active-filter-chip';
import { Badge } from '@agentrail/ui/components/badge';
import { Button } from '@agentrail/ui/components/button';
import { EmptyState } from '@agentrail/ui/components/empty-state';
import { HoldOpen, useKept } from '@agentrail/ui/components/held-open';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { Input } from '@agentrail/ui/components/input';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import {
  SegmentedControl,
  SegmentedControlItem,
} from '@agentrail/ui/components/segmented-control';
import { cn } from '@agentrail/ui/lib/utils';
import { useMarkJourneyAlertsSeen } from '../../api/journey-alerts/mutations';
import {
  DEFAULT_ALERTS_PERIOD,
  useJourneyAlerts,
} from '../../api/journey-alerts/queries';
import type {
  JourneyAlertsListFilters,
  JourneyAlertTab,
} from '../../api/journey-alerts/requests';
import { hasBlockingQueryError } from '../../api/query-state';
import {
  FilterSheet,
  type FilterSelection,
} from '../../components/filter-sheet';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import { RequestError } from '../../components/feedback/request-error';
import { SlowLoading } from '../../components/feedback/slow-loading';
import { aboutLabel } from '../../copy/tooltips';
import { readFailure } from '../../lib/api-error-message';
import { useOrganization } from '../../lib/organization-context';
import { TourRequestContext } from '../../lib/tour-request-context';
import {
  useDebouncedSearch,
  useLocationSearch,
  useReplaceSearchParams,
} from '../../lib/url-state';
import { AgentLogo } from '../simulations/agent-logo';
import { PageSample } from '../tour/page-sample';
import { AlertSheet } from './alert-sheet';
import { Change } from './change';
import { alertsCopy as copy } from './copy';
import { changeOf, isNewInPeriod, neighbours, openStopId } from './model';

type Write = (changes: Record<string, string | undefined>) => void;

const TABS = ['open', 'resolved', 'muted'] as const;
const formatCount = (value: number) => value.toLocaleString('en-US');

/** The table's tab, period, category and search, as the URL holds them. */
function readFilters(params: URLSearchParams): JourneyAlertsListFilters {
  const tab = params.get('tab');
  const kind = params.get('kind');
  return {
    period:
      journeyAlertPeriodSchema.safeParse(params.get('period')).data ??
      DEFAULT_ALERTS_PERIOD,
    tab: tab === 'resolved' || tab === 'muted' ? tab : 'open',
    kind: kind === 'job' || kind === 'outside' ? kind : undefined,
    q: (params.get('q') ?? '').trim(),
  };
}

export function AlertsScreen() {
  const params = useLocationSearch();
  const real = useJourneyAlerts(readFilters(params));
  return (
    <PageSample
      pending={real.isPending}
      empty={
        real.isSuccess &&
        !real.isPlaceholderData &&
        !real.data.hasAnyStops &&
        real.data.jobs.length === 0 &&
        real.data.outside.length === 0
      }
    >
      <AlertsScreenContent />
    </PageSample>
  );
}

function AlertsScreenContent() {
  const { organization, workspace } = useOrganization();
  return <AlertsWorkspace key={`${organization.id}:${workspace.id}`} />;
}

function AlertsWorkspace() {
  const inTour = useContext(TourRequestContext);
  const params = useLocationSearch();
  const replace = useReplaceSearchParams();
  const filters = readFilters(params);
  const alerts = useJourneyAlerts(filters);
  const [mountMs] = useState(() => Date.now());
  const now = useMemo(
    () => new Date(alerts.dataUpdatedAt > 0 ? alerts.dataUpdatedAt : mountMs),
    [alerts.dataUpdatedAt, mountMs],
  );
  const { mutate: markSeen, error: seenError } = useMarkJourneyAlertsSeen();
  // Opening the page clears the navigation badge. The product tour has no badge to clear.
  useEffect(() => {
    if (!inTour) markSeen();
  }, [markSeen, inTour]);

  const blocked = hasBlockingQueryError(alerts);
  const data = blocked ? undefined : alerts.data;
  // A new tab, period, category or search is read while the last rows stay:
  // the table says it is loading rather than show rows that may not match.
  const loading = data === undefined || alerts.isPlaceholderData;
  const rows = loading ? [] : data.alerts;
  const stopId = openStopId(data ?? { jobs: [] }, {
    job: params.get('job'),
    stop: params.get('alert') ?? params.get('stop'),
  });
  const opener = useRef<HTMLButtonElement | null>(null);

  // A job's alert carries its job in the URL too, as Slack and email links do.
  const open = (row: JourneyAlertTableRow, button?: HTMLButtonElement) => {
    if (button) opener.current = button;
    replace({ alert: row.stopId, stop: undefined, job: workflowOf(data, row) });
  };
  const narrowed = filters.kind !== undefined || filters.q.length > 0;
  const clearFilters = () =>
    replace({ period: undefined, kind: undefined, q: undefined });

  return (
    <div className="@container flex min-w-0 flex-col gap-4 pb-6">
      <h1 className="sr-only">{copy.title}</h1>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl
          aria-label={copy.tabsLabel}
          className="gap-0.5 rounded-md border p-0.5"
          value={filters.tab}
          onValueChange={(value) => {
            const tab = TABS.find((one) => one === value);
            if (tab) replace({ tab: tab === 'open' ? undefined : tab });
          }}
        >
          {TABS.filter(
            (tab) =>
              tab !== 'muted' ||
              filters.tab === tab ||
              (data?.counts.muted ?? 0) > 0,
          ).map((tab) => (
            <SegmentedControlItem
              key={tab}
              value={tab}
              className="border-transparent bg-transparent text-muted-foreground data-[state=on]:border-transparent data-[state=on]:bg-[var(--color-bg-highlight)] data-[state=on]:text-foreground [&_[data-slot=segmented-control-count]]:text-muted-foreground"
              {...(data === undefined ? {} : { count: data.counts[tab] })}
            >
              {copy.tabs[tab]}
              {data === undefined && !blocked ? (
                <span role="status">
                  <span className="sr-only">{copy.counting}</span>
                  <Skeleton aria-hidden="true" className="ml-1.5 h-4 w-5" />
                </span>
              ) : null}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
        <Toolbar filters={filters} alerts={data} write={replace} />
      </div>
      <ActiveFilters filters={filters} write={replace} onClear={clearFilters} />
      {seenError ? <RequestError error={seenError} /> : null}
      {blocked ? (
        <RequestError
          error={alerts.error}
          message={readFailure(alerts.error, copy.loadFailed)}
          presentation="blocking"
          retry={() => void alerts.refetch()}
        />
      ) : (
        <>
          {alerts.isError ? (
            <RequestError
              error={alerts.error}
              message={readFailure(alerts.error, copy.refreshFailed)}
              presentation="refresh"
              retry={() => void alerts.refetch()}
            />
          ) : null}
          {!loading && rows.length === 0 ? (
            <AlertsEmpty
              alerts={data}
              filters={filters}
              narrowed={narrowed}
              onClear={clearFilters}
              onViewSevenDays={() => replace({ period: undefined })}
            />
          ) : (
            <>
              <AlertCards
                rows={rows}
                alerts={data}
                loading={loading}
                period={filters.period}
                tab={filters.tab}
                now={now}
                openStopId={stopId}
                onOpen={open}
              />
              {data === undefined ? (
                <div className="px-3 py-2">
                  <SlowLoading label={copy.loading} />
                </div>
              ) : null}
            </>
          )}
        </>
      )}
      <OpenAlert
        stopId={stopId}
        alerts={data}
        rows={rows}
        period={filters.period}
        now={now}
        write={replace}
        restoreFocus={() => opener.current?.focus()}
      />
    </div>
  );
}

function workflowOf(
  alerts: JourneyAlertsTableResponse | undefined,
  row: Pick<JourneyAlertTableRow, 'stopId' | 'kind'>,
): string | undefined {
  if (row.kind !== 'job' || alerts === undefined) return undefined;
  return alerts.jobs.find((job) =>
    job.steps.some((step) =>
      step.lines.some((line) => line.stopId === row.stopId),
    ),
  )?.workflowId;
}

/** The right-hand sheet for the alert the URL names, kept through its close. */
function OpenAlert({
  stopId,
  alerts,
  rows,
  period,
  now,
  write,
  restoreFocus,
}: {
  stopId: string | undefined;
  alerts: JourneyAlertsTableResponse | undefined;
  rows: readonly JourneyAlertTableRow[];
  period: JourneyAlertPeriod;
  now: Date;
  write: Write;
  restoreFocus: () => void;
}) {
  const kept = useKept(stopId);
  const { row, previous, next } = neighbours(rows, kept);
  // An action can move the open alert out of the tab: the sheet keeps the
  // row it last had, so its header keeps the table's words.
  const [lastRow, setLastRow] = useState<JourneyAlertTableRow>();
  if (row !== undefined && row !== lastRow) setLastRow(row);
  const shownRow = row ?? (lastRow?.stopId === kept ? lastRow : undefined);
  const go = (target: JourneyAlertTableRow) =>
    write({
      alert: target.stopId,
      stop: undefined,
      job: workflowOf(alerts, target),
    });
  return (
    <HoldOpen open={stopId !== undefined}>
      {kept === undefined ? null : (
        <AlertSheet
          open={stopId !== undefined}
          stopId={kept}
          row={shownRow}
          alerts={alerts}
          period={period}
          now={now}
          onPrevious={previous ? () => go(previous) : undefined}
          onNext={next ? () => go(next) : undefined}
          onSelectStop={(workflowId, id) =>
            write({ alert: id, stop: undefined, job: workflowId })
          }
          onClose={() =>
            write({ alert: undefined, stop: undefined, job: undefined })
          }
          restoreFocus={restoreFocus}
        />
      )}
    </HoldOpen>
  );
}

/** Search "Search alerts" and the Filter button with its sheet, each in the URL. */
function Toolbar({
  filters,
  alerts,
  write,
}: {
  filters: JourneyAlertsListFilters;
  alerts: JourneyAlertsTableResponse | undefined;
  write: Write;
}) {
  const [search, setSearch] = useDebouncedSearch(filters.q, (value) =>
    write({ q: value.trim() || undefined }),
  );
  const selection: FilterSelection = {
    period: filters.period === DEFAULT_ALERTS_PERIOD ? [] : [filters.period],
    kind: filters.kind === undefined ? [] : [filters.kind],
  };
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <Input
        type="search"
        controlSize="compact"
        name="alert-search"
        autoComplete="off"
        aria-label={copy.search}
        placeholder={copy.search}
        // The API refuses a longer search, which would replace the table.
        maxLength={SEARCH_TEXT_MAX_LENGTH}
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        className="w-[240px] max-w-full"
      />
      <FilterSheet
        selection={selection}
        copy={{
          filter: copy.filter,
          title: copy.filterTitle,
          reset: copy.reset,
          show: copy.showResults,
          buttonLabel: copy.filterButton,
        }}
        groups={[
          {
            key: 'period',
            single: true,
            label: (
              <span className="inline-flex items-center gap-1">
                {copy.period}
                <InfoTip label={aboutLabel(copy.period)}>
                  {copy.periodTip}
                </InfoTip>
              </span>
            ),
            options: JOURNEY_ALERT_PERIODS.map((period) => ({
              value: period,
              label: copy.periodChoices[period],
            })),
          },
          {
            key: 'kind',
            single: true,
            label: copy.category,
            options: (['job', 'outside'] as const).map((kind) => ({
              value: kind,
              label: copy.kinds[kind],
              count: alerts?.kindCounts[kind],
            })),
          },
        ]}
        onApply={(next) => {
          const [period] = next.period ?? [];
          const [kind] = next.kind ?? [];
          write({
            period: period === DEFAULT_ALERTS_PERIOD ? undefined : period,
            kind,
          });
        }}
      />
    </div>
  );
}

/** The chosen period and category as chips, and Clear filters with a search. */
function ActiveFilters({
  filters,
  write,
  onClear,
}: {
  filters: JourneyAlertsListFilters;
  write: Write;
  onClear: () => void;
}) {
  const period =
    filters.period === DEFAULT_ALERTS_PERIOD ? null : filters.period;
  if (period === null && filters.kind === undefined && filters.q.length === 0)
    return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {period === null ? null : (
        <ActiveFilterChip
          filterKey={copy.period}
          value={copy.periodChoices[period]}
          onRemove={() => write({ period: undefined })}
        />
      )}
      {filters.kind === undefined ? null : (
        <ActiveFilterChip
          filterKey={copy.category}
          value={copy.kinds[filters.kind]}
          onRemove={() => write({ kind: undefined })}
        />
      )}
      <Button type="button" size="sm" variant="ghost" onClick={onClear}>
        {copy.clearFilters}
      </Button>
    </div>
  );
}

const DAY_MINUTES = 24 * 60;

// Nothing has settled in the last 24 hours yet: journeys settle a day after
// their last step, so only longer periods can hold alerts.
function settles24h(
  alerts: JourneyAlertsTableResponse,
  filters: JourneyAlertsListFilters,
): boolean {
  return (
    filters.tab === 'open' &&
    filters.period === '24h' &&
    alerts.settlementWindowMinutes >= DAY_MINUTES &&
    alerts.jobs.every((job) => job.counted === 0) &&
    alerts.outside.length === 0 &&
    alerts.probes === 0
  );
}

/**
 * No rows: none ever, none matching the search or category, none open in the
 * period, or none resolved or muted.
 */
function AlertsEmpty({
  alerts,
  filters,
  narrowed,
  onClear,
  onViewSevenDays,
}: {
  alerts: JourneyAlertsTableResponse;
  filters: JourneyAlertsListFilters;
  narrowed: boolean;
  onClear: () => void;
  onViewSevenDays: () => void;
}) {
  if (!narrowed && settles24h(alerts, filters))
    return (
      <EmptyState
        className="min-h-[280px] py-10"
        illustration={<RaccoonIllustration />}
        title={copy.settlement24hTitle}
        description={copy.settlement24hDescription(
          alerts.settlementWindowMinutes,
        )}
        action={
          <Button size="sm" variant="outline" onClick={onViewSevenDays}>
            {copy.viewSevenDays}
          </Button>
        }
      />
    );
  const title = !alerts.hasAnyStops
    ? copy.emptyTitle
    : narrowed
      ? copy.noMatches
      : filters.tab === 'open'
        ? copy.emptyPeriodTitle(filters.period)
        : copy.emptyTab[filters.tab];
  return (
    <EmptyState
      className="min-h-[280px] py-10"
      illustration={<RaccoonIllustration />}
      title={title}
      action={
        alerts.hasAnyStops && narrowed ? (
          <Button variant="secondary" size="sm" onClick={onClear}>
            {copy.clearFilters}
          </Button>
        ) : undefined
      }
    />
  );
}

const cardGrid = 'grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4';
const cardLayout =
  'flex flex-col justify-between gap-4 rounded-lg border bg-[var(--color-bg-surface)] p-4';
const statusVariants = {
  new: 'error',
  open: 'warning',
  resolved: 'success',
  muted: 'neutral',
} as const;

function AlertCards({
  rows,
  alerts,
  loading,
  period,
  tab,
  now,
  openStopId,
  onOpen,
}: {
  rows: readonly JourneyAlertTableRow[];
  alerts: JourneyAlertsTableResponse | undefined;
  loading: boolean;
  period: JourneyAlertPeriod;
  tab: JourneyAlertTab;
  now: Date;
  openStopId: string | undefined;
  onOpen: (row: JourneyAlertTableRow, button: HTMLButtonElement) => void;
}) {
  if (loading) {
    return (
      <div role="status" className={cardGrid}>
        <span className="sr-only">{copy.loading}</span>
        {[0, 1, 2, 3].map((key) => (
          <div key={key} aria-hidden="true" className={cardLayout}>
            <Skeleton className="h-5 w-16" />
            <Skeleton className="h-9 w-3/4" />
            <Skeleton className="h-7 w-20" />
            <Skeleton className="h-4 w-2/3" />
          </div>
        ))}
      </div>
    );
  }
  const firstJob = rows.find((row) => row.kind === 'job')?.stopId;
  const firstOutside = rows.find((row) => row.kind === 'outside')?.stopId;
  const stops = [
    ...(alerts?.outside ?? []),
    ...(alerts?.jobs.flatMap((job) =>
      job.steps.flatMap((step) => step.lines),
    ) ?? []),
  ];
  const agentsByStop = new Map(stops.map((stop) => [stop.stopId, stop.agents]));
  return (
    <ul role="list" aria-label={copy.title} className={cardGrid}>
      {rows.map((row) => {
        const isNew =
          tab === 'open' &&
          row.category !== 'waiting_on_sign_in' &&
          isNewInPeriod(row.firstSeenAt, period, now);
        const agents = agentsByStop.get(row.stopId) ?? [];
        const agentNames = [
          ...new Set(
            agents.flatMap(({ name }) => (name === null ? [] : [name])),
          ),
        ];
        return (
          <AlertCard
            key={row.stopId}
            row={row}
            agentNames={agentNames}
            status={row.muted ? 'muted' : isNew ? 'new' : row.state}
            selected={row.stopId === openStopId}
            tourTarget={
              row.stopId === firstJob
                ? 'known'
                : row.stopId === firstOutside
                  ? 'outside'
                  : undefined
            }
            onOpen={(button) => onOpen(row, button)}
          />
        );
      })}
    </ul>
  );
}

function AlertCard({
  row,
  agentNames,
  status,
  selected,
  tourTarget,
  onOpen,
}: {
  row: JourneyAlertTableRow;
  agentNames: readonly string[];
  status: keyof typeof statusVariants;
  selected: boolean;
  tourTarget: 'known' | 'outside' | undefined;
  onOpen: (button: HTMLButtonElement) => void;
}) {
  const waiting = row.category === 'waiting_on_sign_in';
  const shown = agentNames.slice(0, 2);
  const overflow = agentNames.length - shown.length;
  return (
    <li
      className={`${cardLayout} relative cursor-pointer hover:border-[var(--color-border-strong)] data-[state=selected]:border-[var(--color-border-strong)] data-[state=selected]:bg-[var(--color-bg-highlight)]`}
      data-tour={tourTarget}
      data-state={selected ? 'selected' : undefined}
    >
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-xs text-muted-foreground">
            {copy.number(row.number)}
          </span>
          <Badge variant={statusVariants[status]}>
            {status === 'new' ? (
              <Circle aria-hidden="true" className="fill-current" />
            ) : null}
            {status === 'open' ? <Circle aria-hidden="true" /> : null}
            {status === 'new' ? copy.newBadge : copy.tabs[status]}
          </Badge>
        </div>
        <div>
          <button
            type="button"
            aria-haspopup="dialog"
            aria-expanded={selected}
            className={`text-left text-sm font-semibold wrap-anywhere after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring ${row.kind === 'outside' ? 'font-mono' : ''}`}
            onClick={(event) => onOpen(event.currentTarget)}
          >
            {row.title}
          </button>
          <p className="mt-1 text-xs text-muted-foreground">{row.reason}</p>
        </div>
      </div>
      <div className="mt-auto flex flex-col gap-2">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <p className="text-xs text-muted-foreground">
            <span className="text-2xl font-semibold text-foreground tabular-nums">
              {formatCount(row.stopped)}
            </span>{' '}
            {waiting
              ? copy.waitingCount(row.stopped)
              : copy.stopCount(row.stopped)}
          </p>
          <Change
            change={changeOf(row.stopped, row.previousStopped)}
            rising={waiting ? 'neutral' : 'negative'}
          />
        </div>
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span className="inline-flex shrink items-center gap-1.5 text-xs leading-4 whitespace-normal">
            <span
              aria-hidden="true"
              data-slot="alert-category-mark"
              className={cn(
                'size-1.5 shrink-0 rounded-[1px]',
                row.category === 'did_not_continue'
                  ? 'bg-[var(--dot-warning)]'
                  : row.category === 'refused'
                    ? 'bg-[var(--ui-red)]'
                    : 'bg-[var(--ui-blue)]',
              )}
            />
            {copy.triage.categories[row.category]}
          </span>
          <AlertAgents
            agentNames={agentNames}
            shown={shown}
            overflow={overflow}
            count={row.agents}
          />
        </div>
      </div>
    </li>
  );
}

// Exact normalized lookup against shipped agent catalog IDs and explicit
// display/actor names so lookalike strings (e.g. "not-claude") fall back to
// plain muted text instead of showing a misleading brand mark.
const ALERT_AGENT_MARKS: Readonly<Record<string, string>> = {
  'claude-code': 'claude-code',
  'claude code': 'claude-code',
  claude: 'claude-code',
  claudebot: 'claude-code',
  'claude-user': 'claude-code',
  'claude-searchbot': 'claude-code',
  codex: 'codex',
  'openai codex': 'codex',
  cursor: 'cursor',
  opencode: 'opencode',
  antigravity: 'antigravity',
  'grok-build': 'grok-build',
  'grok build': 'grok-build',
  grok: 'grok-build',
  pi: 'pi',
  openclaw: 'openclaw',
  chatgpt: 'openai',
  'chatgpt agent': 'openai',
  'chatgpt-user': 'openai',
  openai: 'openai',
  gptbot: 'openai',
  'oai-searchbot': 'openai',
  perplexity: 'perplexity',
  perplexitybot: 'perplexity',
  'perplexity-user': 'perplexity',
};

function resolveAlertAgentMark(name: string): string | null {
  const key = name.trim().toLowerCase().replace(/\s+/g, ' ');
  return Object.hasOwn(ALERT_AGENT_MARKS, key)
    ? (ALERT_AGENT_MARKS[key] ?? null)
    : null;
}

function AlertAgents({
  agentNames,
  shown,
  overflow,
  count,
}: {
  agentNames: readonly string[];
  shown: readonly string[];
  overflow: number;
  count: number;
}) {
  if (shown.length === 0) {
    return (
      <span className="min-w-0 text-right wrap-anywhere">
        {copy.agents(count)}
      </span>
    );
  }
  const resolved = shown.map((name) => ({
    name,
    mark: resolveAlertAgentMark(name),
  }));
  const hasAnyLogo = resolved.some((item) => item.mark !== null);
  return (
    <span className="min-w-0 text-right wrap-anywhere">
      <span className="sr-only">{agentNames.join(', ')}</span>
      {hasAnyLogo ? (
        <span
          aria-hidden="true"
          data-slot="alert-agent-logos"
          className="inline-flex shrink-0 items-center gap-1.5"
        >
          {resolved.map(({ name, mark }) => {
            if (mark === null) {
              return (
                <span key={name} className="text-xs text-muted-foreground">
                  {name}
                </span>
              );
            }
            return (
              <span key={name} title={name} className="inline-flex shrink-0">
                <AgentLogo agent={mark} provider="" className="size-5" />
              </span>
            );
          })}
          {overflow > 0 ? (
            <span className="font-numeric text-xs text-muted-foreground tabular-nums">
              +{String(overflow)}
            </span>
          ) : null}
        </span>
      ) : (
        <span aria-hidden="true">
          {shown.join(', ')}
          {overflow > 0 ? ` +${String(overflow)}` : ''}
        </span>
      )}
    </span>
  );
}
