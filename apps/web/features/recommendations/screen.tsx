'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ListFilter, MoreHorizontal, RefreshCw } from 'lucide-react';
import {
  productTourSampleIdPrefix,
  recommendationStatusSchema,
  type RecommendationSummary,
} from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { CountBadge } from '@agentrail/ui/components/count-badge';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@agentrail/ui/components/dropdown-menu';
import { Input } from '@agentrail/ui/components/input';
import { TablePagination } from '@agentrail/ui/components/pagination';
import {
  Table,
  TableFrame,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowLink,
  TableState,
} from '@agentrail/ui/components/table';
import {
  useRecommendation,
  useRecommendationList,
} from '../../api/recommendations/queries';
import type { RecommendationStageFilter } from '../../api/recommendations/requests';
import { hasBlockingQueryError } from '../../api/query-state';
import { RequestError } from '../../components/feedback/request-error';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import { ShellTopBarActions } from '../../components/layout/top-bar-actions';
import { errorMessage } from '../../lib/api-error-message';
import { routes } from '../../lib/routes';
import {
  useDebouncedSearch,
  useLocationSearch,
  useReplaceSearchParams,
} from '../../lib/url-state';
import { useChatPageRecord } from '../ask-agentrail/page-record';
import { PageSample } from '../tour/page-sample';
import { pageOf } from '../workflows/list-model';
import { RecommendationMenuItems } from './actions';
import { recommendationsCopy as copy } from './copy';
import { RecommendationDetailPage } from './detail';
import {
  DEFAULT_FILTERS,
  RecommendationFilterSheet,
  type RecommendationFilters,
} from './filter-sheet';
import { RecommendationsTableLoading } from './recommendations-loading';
import {
  pickedACompetitor,
  RecommendationStatusPill,
  shortDay,
} from './status';

const COLUMNS = 5;
const PAGE_SIZES = [25, 50, 100] as const;
const DEFAULT_PAGE_SIZE = 25;
const LIST_HEADING_ID = 'recommendations-list-heading';
// How often "Updated {N} minutes ago" is worked out again.
const CLOCK_MS = 30_000;

function parsePageSize(value: string | null) {
  const parsed = Number(value);
  return PAGE_SIZES.find((size) => size === parsed) ?? DEFAULT_PAGE_SIZE;
}

// A missing or unreadable page is the first; past the last, the last.
function parsePage(value: string | null) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 1;
}

function parseStage(
  value: string | null,
): RecommendationStageFilter | undefined {
  return value === 'find' || value === 'choose' || value === 'use'
    ? value
    : undefined;
}

export function RecommendationsScreen() {
  const params = useLocationSearch();
  const replace = useReplaceSearchParams();
  const chosen = params.get('recommendation') ?? '';
  const sampleRecord = chosen.startsWith(productTourSampleIdPrefix);
  // The unfiltered list says whether the workspace has any recommendation
  // in any status; it is the same read the page opens with.
  const everything = useRecommendationList({ status: 'open' });
  const total =
    everything.data === undefined
      ? undefined
      : Object.values(everything.data.counts.status).reduce(
          (sum, count) => sum + count,
          0,
        );
  return (
    <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-4">
      <h1 className="sr-only">{copy.title}</h1>
      <PageSample
        pending={everything.isPending}
        sampleRecord={sampleRecord}
        empty={total === 0}
        exitHref={sampleRecord ? routes.recommendations : undefined}
        onExit={() => replace({ recommendation: undefined })}
      >
        <RecommendationsContent params={params} />
      </PageSample>
    </div>
  );
}

type ListQuery = ReturnType<typeof useRecommendationList>;
type DetailQuery = ReturnType<typeof useRecommendation>;

function readView(params: URLSearchParams) {
  return {
    status:
      recommendationStatusSchema.safeParse(params.get('status')).data ?? 'open',
    stage: parseStage(params.get('stage')),
    q: params.get('q') ?? '',
    chosen: params.get('recommendation') ?? '',
    page: parsePage(params.get('page')),
    pageSize: parsePageSize(params.get('perPage')),
  };
}

/** The opened row and the rows either side of it in the filtered list. */
function neighbours(items: readonly RecommendationSummary[], id: string) {
  const index = items.findIndex((item) => item.id === id);
  if (index < 0)
    return {
      summary: undefined,
      position: undefined,
      previousId: undefined,
      nextId: undefined,
    };
  return {
    summary: items[index],
    position: { index: index + 1, count: items.length },
    previousId: items[index - 1]?.id,
    nextId: items[index + 1]?.id,
  };
}

/**
 * Back from a recommendation, focus returns to its row, or to the list's
 * heading when the row is not on the page shown.
 */
function useFocusReturn(chosen: string) {
  const opened = useRef('');
  useEffect(() => {
    if (chosen) {
      opened.current = chosen;
      return;
    }
    const id = opened.current;
    if (!id) return;
    opened.current = '';
    const row = [
      ...document.querySelectorAll<HTMLElement>('[data-recommendation-row]'),
    ].find((one) => one.dataset.recommendationRow === id);
    (row ?? document.getElementById(LIST_HEADING_ID))?.focus();
  }, [chosen]);
}

// Coon reads the open recommendation as the page's record.
function useOpenRecordForChat(detail: DetailQuery) {
  const selected = hasBlockingQueryError(detail) ? undefined : detail.data;
  useChatPageRecord(
    selected
      ? { kind: 'recommendation', id: selected.id, name: selected.headline }
      : null,
  );
}

function RecommendationsContent({ params }: { params: URLSearchParams }) {
  const replace = useReplaceSearchParams();
  const { status, stage, q, chosen, page, pageSize } = readView(params);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [search, setSearch] = useDebouncedSearch(q, (value) =>
    replace({ q: value.trim() || undefined, page: undefined }),
  );

  const list = useRecommendationList({ status, stage, q });
  const detail = useRecommendation(chosen);
  useOpenRecordForChat(detail);
  const blocked = hasBlockingQueryError(list);
  const items = blocked ? [] : (list.data?.items ?? []);
  const counts = blocked ? undefined : list.data?.counts;
  const narrowed =
    status !== 'open' || stage !== undefined || q.trim().length > 0;
  const paged = pageOf(items, page, pageSize);
  useFocusReturn(chosen);

  function open(id: string) {
    replace({ recommendation: id });
  }
  function applyFilters(next: RecommendationFilters) {
    replace({
      status: next.status === DEFAULT_FILTERS.status ? undefined : next.status,
      stage: next.stage,
      page: undefined,
    });
  }
  function clearFilters() {
    setSearch('');
    replace({
      status: undefined,
      stage: undefined,
      q: undefined,
      page: undefined,
    });
  }
  const topBar = (
    <RecommendationsRefresh list={list} detail={chosen ? detail : undefined} />
  );

  if (chosen)
    return (
      <>
        {topBar}
        <RecommendationDetailPage
          id={chosen}
          detail={detail}
          {...neighbours(items, chosen)}
          onNavigate={open}
          onBack={() => replace({ recommendation: undefined })}
        />
      </>
    );

  return (
    <>
      {topBar}

      <RecommendationsToolbar
        heading={copy.heading[status]}
        count={counts?.status[status]}
        search={search}
        onSearch={setSearch}
        activeFilters={(status === 'open' ? 0 : 1) + (stage ? 1 : 0)}
        filtersOpen={filtersOpen}
        onOpenFilters={() => setFiltersOpen(true)}
      />

      <RecommendationsTable
        list={list}
        heading={copy.heading[status]}
        rows={
          <RecommendationRows
            items={paged.items}
            emptyTitle={
              stage !== undefined || q.trim().length > 0
                ? copy.filteredEmpty
                : copy.empty[status]
            }
            onClearFilters={narrowed ? clearFilters : undefined}
            onOpen={open}
          />
        }
        pagination={
          items.length === 0 ? null : (
            <RecommendationsPagination
              paged={paged}
              total={items.length}
              pageSize={pageSize}
            />
          )
        }
      />

      <RecommendationFilterSheet
        open={filtersOpen}
        filters={{ status, stage }}
        counts={counts}
        onOpenChange={setFiltersOpen}
        onApply={applyFilters}
      />
    </>
  );
}

/** The top bar's Refresh: the list, and the open recommendation if any. */
function RecommendationsRefresh({
  list,
  detail,
}: {
  list: ListQuery;
  detail: DetailQuery | undefined;
}) {
  return (
    <ShellTopBarActions>
      <RefreshControl
        updatedAt={list.dataUpdatedAt}
        refreshing={list.isFetching || detail?.isFetching === true}
        onRefresh={() => {
          void list.refetch();
          if (detail) void detail.refetch();
        }}
      />
    </ShellTopBarActions>
  );
}

/** The footer under the rows: the range shown, rows per page, and pages. */
function RecommendationsPagination({
  paged,
  total,
  pageSize,
}: {
  paged: ReturnType<typeof pageOf<RecommendationSummary>>;
  total: number;
  pageSize: number;
}) {
  const replace = useReplaceSearchParams();
  return (
    <TablePagination
      page={paged.page}
      pageCount={paged.pageCount}
      rowsPerPage={pageSize}
      rowsPerPageOptions={PAGE_SIZES}
      range={paged.range}
      totalItems={total}
      onPageChange={(next) =>
        replace({ page: next === 1 ? undefined : String(next) })
      }
      onRowsPerPageChange={(size) =>
        replace({
          perPage: size === DEFAULT_PAGE_SIZE ? undefined : String(size),
          page: undefined,
        })
      }
    />
  );
}

/**
 * The table keeps its header in every state. A failed read with nothing to
 * show replaces the rows; a failed refresh keeps the rows and says so above.
 */
function RecommendationsTable({
  list,
  heading,
  rows,
  pagination,
}: {
  list: ListQuery;
  heading: string;
  rows: ReactNode;
  pagination: ReactNode;
}) {
  const blocked = hasBlockingQueryError(list);
  const retry = () => {
    void list.refetch();
  };
  return (
    <>
      {list.isError && !blocked ? (
        <RequestError
          error={list.error}
          message={errorMessage(list.error)}
          presentation="refresh"
          retryLabel={copy.refresh}
          retry={retry}
        />
      ) : null}
      <TableFrame data-tour="problem">
        {/* Below the columns' width the table scrolls sideways rather than
            squeezing the headline. */}
        <Table aria-label={heading} className="min-w-[808px] table-fixed">
          <TableHeader>
            <TableRow>
              <TableHead className="min-w-[280px]">
                {copy.columns.problem}
              </TableHead>
              <TableHead className="w-36">{copy.columns.status}</TableHead>
              <TableHead className="w-56">{copy.columns.impact}</TableHead>
              <TableHead className="w-28">{copy.columns.lastSeen}</TableHead>
              <TableHead className="w-12">
                <span className="sr-only">{copy.columns.actions}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {blocked ? (
              <TableState
                columns={COLUMNS}
                state="error"
                title={copy.error.title}
                description={errorMessage(list.error)}
                action={
                  <Button type="button" variant="secondary" onClick={retry}>
                    {copy.error.retry}
                  </Button>
                }
              />
            ) : list.data === undefined ? (
              <RecommendationsTableLoading />
            ) : (
              rows
            )}
          </TableBody>
        </Table>
        {blocked || list.data === undefined ? null : pagination}
      </TableFrame>
    </>
  );
}

function RecommendationsToolbar({
  heading,
  count,
  search,
  onSearch,
  activeFilters,
  filtersOpen,
  onOpenFilters,
}: {
  heading: string;
  count: number | undefined;
  search: string;
  onSearch: (value: string) => void;
  activeFilters: number;
  filtersOpen: boolean;
  onOpenFilters: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <h2
        id={LIST_HEADING_ID}
        tabIndex={-1}
        className="flex items-center gap-2 text-base font-semibold outline-none"
      >
        {heading}
        {count === undefined ? null : <CountBadge>{count}</CountBadge>}
      </h2>
      <div className="ml-auto flex items-center gap-2">
        <Input
          type="search"
          controlSize="compact"
          name="recommendation-search"
          autoComplete="off"
          value={search}
          aria-label={copy.search}
          placeholder={copy.search}
          onChange={(event) => onSearch(event.target.value)}
          className="w-72 max-w-full"
        />
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-tour="status"
          aria-expanded={filtersOpen}
          aria-label={
            activeFilters > 0
              ? `${copy.filter}, ${copy.filterActive(activeFilters)}`
              : copy.filter
          }
          onClick={onOpenFilters}
        >
          <ListFilter aria-hidden="true" />
          {copy.filter}
          {activeFilters > 0 ? (
            <CountBadge variant="active" aria-hidden="true">
              {activeFilters}
            </CountBadge>
          ) : null}
        </Button>
      </div>
    </div>
  );
}

/**
 * The loaded rows, or the empty state: the status's own words, or, when a
 * stage or search narrowed it, a way to clear them.
 */
function RecommendationRows({
  items,
  emptyTitle,
  onClearFilters,
  onOpen,
}: {
  items: readonly RecommendationSummary[];
  emptyTitle: string;
  onClearFilters: (() => void) | undefined;
  onOpen: (id: string) => void;
}) {
  if (items.length === 0)
    return onClearFilters ? (
      <TableState
        columns={COLUMNS}
        state="empty"
        title={emptyTitle}
        action={
          <Button type="button" variant="secondary" onClick={onClearFilters}>
            {copy.clearFilters}
          </Button>
        }
      />
    ) : (
      <TableState
        columns={COLUMNS}
        state="empty"
        illustration={<RaccoonIllustration />}
        title={emptyTitle}
      />
    );
  return items.map((item) => (
    <RecommendationRow
      key={item.id}
      item={item}
      onOpen={() => onOpen(item.id)}
    />
  ));
}

/**
 * What happened or its cause, and who it affects. The stage word stays off
 * the row: the stage filter already names it, and alone ("Find") it read as
 * an unexplained label.
 */
function subLine(item: RecommendationSummary) {
  return [
    item.cause ? copy.causes[item.cause] : copy.whatHappened[item.whatHappened],
    item.affects,
  ].join(' · ');
}

function RecommendationRow({
  item,
  onOpen,
}: {
  item: RecommendationSummary;
  onOpen: () => void;
}) {
  return (
    <TableRow>
      <TableCell className="whitespace-normal">
        <TableRowLink>
          <button
            type="button"
            data-recommendation-row={item.id}
            className="block w-full text-left"
            onClick={onOpen}
          >
            <span className="block font-medium break-words">
              {item.headline}
            </span>
            <span className="mt-0.5 block text-xs break-words text-muted-foreground">
              {subLine(item)}
            </span>
          </button>
        </TableRowLink>
      </TableCell>
      <TableCell>
        <RecommendationStatusPill status={item.status} />
      </TableCell>
      <TableCell className="whitespace-normal">
        <Impact item={item} />
      </TableCell>
      <TableCell className="text-muted-foreground tabular-nums">
        {shortDay(item.lastSeenAt)}
      </TableCell>
      <TableCell className="relative z-10">
        <RowMenu item={item} onOpen={onOpen} />
      </TableCell>
    </TableRow>
  );
}

/** "{hit} of {reached}" over what a hit was; a dash without the counts. */
function Impact({ item }: { item: RecommendationSummary }) {
  const { hitRuns } = item;
  if (hitRuns === undefined)
    return <span className="text-muted-foreground">{copy.none}</span>;
  return (
    <>
      <span className="block font-medium tabular-nums">
        {copy.outOf(hitRuns.hit, hitRuns.reached)}
      </span>
      <span className="mt-0.5 block text-xs text-muted-foreground">
        {pickedACompetitor(item)
          ? copy.impactChoseCompetitor(hitRuns.reached)
          : copy.impactHit(hitRuns.reached)}
      </span>
    </>
  );
}

/**
 * Always shown. Recheck is offered only once the detail says the API offers
 * it, so the menu reads the detail while it is open.
 */
function RowMenu({
  item,
  onOpen,
}: {
  item: RecommendationSummary;
  onOpen: () => void;
}) {
  const [open, setOpen] = useState(false);
  const detail = useRecommendation(open ? item.id : '');
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          size="kebab"
          variant="ghost"
          aria-label={copy.rowActions(item.headline)}
        >
          <MoreHorizontal aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" width="actions">
        <RecommendationMenuItems
          id={item.id}
          status={item.status}
          recheckOffered={
            detail.data !== undefined && detail.data.actions.recheck !== null
          }
          onOpen={onOpen}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** "Updated {N} minutes ago" since the list was read, and Refresh. */
function RefreshControl({
  updatedAt,
  refreshing,
  onRefresh,
}: {
  updatedAt: number;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => window.clearInterval(timer);
  }, []);
  const minutes =
    updatedAt === 0
      ? undefined
      : Math.floor(Math.max(0, now - updatedAt) / 60_000);
  return (
    <>
      {minutes === undefined ? null : (
        <span className="text-xs text-muted-foreground">
          {copy.updated(minutes)}
        </span>
      )}
      <Button
        type="button"
        variant="secondary"
        size="sm"
        disabled={refreshing}
        onClick={onRefresh}
      >
        <RefreshCw aria-hidden="true" data-icon="inline-start" />
        {refreshing ? copy.refreshing : copy.refresh}
      </Button>
    </>
  );
}
