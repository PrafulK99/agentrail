'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { RotateCcw, Search, SlidersHorizontal } from 'lucide-react';
import { SEARCH_TEXT_MAX_LENGTH } from '@agentrail/contracts';
import { Alert, AlertDescription } from '@agentrail/ui/components/alert';
import { Button } from '@agentrail/ui/components/button';
import { EmptyState } from '@agentrail/ui/components/empty-state';
import { Input } from '@agentrail/ui/components/input';
import { TablePagination } from '@agentrail/ui/components/pagination';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { TableFrame } from '@agentrail/ui/components/table';
import { CircleAlert } from 'lucide-react';
import type {
  ExecutionFilters,
  ExecutionWindow,
} from '../../api/simulations/keys';
import { useExecutionPage } from '../../api/simulations/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { apiCopy } from '../../copy/api';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import { SlowLoading } from '../../components/feedback/slow-loading';
import { errorMessage } from '../../lib/api-error-message';
import { useTableWindow } from '../../lib/page-window';
import { routes } from '../../lib/routes';
import { useLocationSearch, useReplaceSearchParams } from '../../lib/url-state';
import { executionWindow } from '../../lib/execution-window';
import { executionCopy as copy, settingsCopy } from './copy';
import { ExecutionTable } from './execution-table';
import { ActiveFilters, ExecutionFilterSheet } from './execution-filter-sheet';
import {
  executionFilterParams,
  hasExecutionFilters,
  readExecutionFilters,
} from './filters';
import { timeOfDay } from './format';
import {
  DEFAULT_EXECUTION_PAGE_SIZE,
  EXECUTION_PAGE_SIZES,
  executionRange,
  type ExecutionRange,
} from './list-model';
import { RunSettingsDialog } from './run-settings-dialog';

const PAGE_SIZES = new Set<number>(EXECUTION_PAGE_SIZES);
// How long typing rests before the search is sent: each search is a request.
const SEARCH_DELAY_MS = 300;

// The search the API is asked for: what was typed, once typing has rested.
// A search the page opened with is asked for at once.
function useSettledSearch(text: string) {
  const [settled, setSettled] = useState(text);
  useEffect(() => {
    if (text === settled) return;
    const timer = setTimeout(() => setSettled(text), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [text, settled]);
  return settled;
}

function readPage(value: string | null) {
  if (value === null || !/^[1-9]\d*$/.test(value)) return 1;
  return Number(value);
}

function readPageSize(value: string | null) {
  const page = readPage(value);
  return PAGE_SIZES.has(page) ? page : DEFAULT_EXECUTION_PAGE_SIZE;
}

/**
 * The page of runs the URL's filters, search and page ask for, read from the
 * API one page at a time. The Run settings dialog opens from the toolbar and
 * from `?settings=1` (where `/executions/settings` now leads).
 */
export function ExecutionsPanel() {
  const params = useLocationSearch();
  const replaceParams = useReplaceSearchParams();
  const filters = useMemo(() => readExecutionFilters(params), [params]);
  const query = params.get('q') ?? '';
  const search = useSettledSearch(query.trim());
  const dateRange = executionRange(params.get('range'));
  const [openedAt] = useState(() => Date.now());
  const dates = executionWindow(dateRange, openedAt);
  const page = readPage(params.get('page'));
  const pageSize = readPageSize(params.get('pageSize'));
  const settingsOpen = params.get('settings') === '1';
  const list = useExecutionPage({
    filters,
    search,
    page,
    pageSize,
    window: dates,
  });
  const blocked = hasBlockingQueryError(list);
  const clamp = useCallback(
    (next: number) =>
      replaceParams({ page: next <= 1 ? undefined : String(next) }),
    [replaceParams],
  );
  const window = useTableWindow({
    page,
    pageSize,
    query: list,
    onClamp: clamp,
  });
  const filtered =
    hasExecutionFilters(filters) ||
    search.length > 0 ||
    dateRange !== undefined;
  const write = (changes: Record<string, string | undefined>) =>
    replaceParams(changes);
  const writeFilters = (next: ExecutionFilters) =>
    write({ ...executionFilterParams(next), page: undefined });
  const clearAll = () =>
    write({
      ...executionFilterParams({}),
      q: undefined,
      range: undefined,
      page: undefined,
    });
  const retry = () => void list.refetch();
  const loaded =
    list.data !== undefined && window !== undefined && !blocked
      ? { data: list.data, window }
      : undefined;
  return (
    <div className="flex min-w-0 flex-col gap-4 pb-6">
      <h1 className="sr-only">{copy.title}</h1>
      <Toolbar
        runs={loaded?.data.total}
        query={query}
        filters={filters}
        dateRange={dateRange}
        window={dates}
        search={search}
        onQueryChange={(next) =>
          write({ q: next.length > 0 ? next : undefined, page: undefined })
        }
        onApply={(next) =>
          write({
            ...executionFilterParams(next.filters),
            range: next.range,
            page: undefined,
          })
        }
        onSettings={() => write({ settings: '1' })}
      />
      <ActiveFilters
        filters={filters}
        dateRange={dateRange}
        onFiltersChange={writeFilters}
        onRangeClear={() => write({ range: undefined, page: undefined })}
        onClear={clearAll}
        searching={query.trim().length > 0}
      />
      {blocked ? (
        <ExecutionsError error={list.error} retry={retry} />
      ) : loaded === undefined ? (
        <TableFrame>
          <ExecutionTable executions={[]} readAt={openedAt} loading />
          <div className="px-3 py-2">
            <SlowLoading label={copy.loadingRuns} />
          </div>
        </TableFrame>
      ) : (
        <>
          {list.isError ? (
            <StaleRuns
              readAt={list.dataUpdatedAt}
              error={list.error}
              refresh={retry}
            />
          ) : null}
          {loaded.data.total === 0 ? (
            filtered ? (
              <ExecutionsNoMatches onClear={clearAll} />
            ) : (
              <ExecutionsEmpty />
            )
          ) : (
            <TableFrame>
              <ExecutionTable
                executions={loaded.data.items}
                readAt={list.dataUpdatedAt}
                loading={false}
              />
              <TablePagination
                page={loaded.window.page}
                pageCount={loaded.window.pageCount}
                rowsPerPage={pageSize}
                rowsPerPageOptions={[...EXECUTION_PAGE_SIZES]}
                range={loaded.window.range}
                totalItems={loaded.data.total}
                onPageChange={(next) =>
                  write({ page: next <= 1 ? undefined : String(next) })
                }
                onRowsPerPageChange={(next) =>
                  write({
                    pageSize:
                      next === DEFAULT_EXECUTION_PAGE_SIZE
                        ? undefined
                        : String(next),
                    page: undefined,
                  })
                }
              />
            </TableFrame>
          )}
        </>
      )}
      <RunSettingsDialog
        open={settingsOpen}
        onOpenChange={(open) => write({ settings: open ? '1' : undefined })}
      />
    </div>
  );
}

function Toolbar({
  runs,
  query,
  filters,
  dateRange,
  window,
  search,
  onQueryChange,
  onApply,
  onSettings,
}: {
  /** The runs the search and filters match; undefined while reading. */
  runs: number | undefined;
  query: string;
  filters: ExecutionFilters;
  dateRange: ExecutionRange | undefined;
  window: ExecutionWindow;
  search: string;
  onQueryChange: (query: string) => void;
  onApply: (next: {
    filters: ExecutionFilters;
    range: ExecutionRange | undefined;
  }) => void;
  onSettings: () => void;
}) {
  return (
    <div
      data-tour="period"
      className="flex flex-wrap items-center justify-between gap-3"
    >
      {runs === undefined ? (
        <span role="status">
          <span className="sr-only">{copy.countingRuns}</span>
          <Skeleton aria-hidden="true" className="h-4 w-16" />
        </span>
      ) : (
        <p className="text-[13px] text-muted-foreground">
          {copy.runCount(runs)}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-[240px] max-w-full">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[var(--color-text-placeholder)]"
          />
          <Input
            controlSize="compact"
            aria-label={copy.searchPrompts}
            placeholder={copy.searchPrompts}
            // The API refuses a longer search, which would replace the page.
            maxLength={SEARCH_TEXT_MAX_LENGTH}
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            className="pl-8"
          />
        </div>
        <ExecutionFilterSheet
          filters={filters}
          dateRange={dateRange}
          counts={{ window, search }}
          onApply={onApply}
        />
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={onSettings}
        >
          <SlidersHorizontal aria-hidden="true" />
          {settingsCopy.open}
        </Button>
      </div>
    </div>
  );
}

/** The read failed before any runs arrived: what failed, and Try again. */
function ExecutionsError({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  return (
    <EmptyState
      role="alert"
      className="mx-auto min-h-[362px] max-w-[600px] py-16"
      illustration={<RaccoonIllustration />}
      title={copy.unavailableTitle}
      description={errorMessage(error)}
      action={
        <Button type="button" variant="secondary" onClick={retry}>
          <RotateCcw aria-hidden="true" />
          {apiCopy.retry}
        </Button>
      }
    />
  );
}

/** A refresh failed: the last rows stay, with when they were read and why updates stopped. */
function StaleRuns({
  readAt,
  error,
  refresh,
}: {
  readAt: number;
  error: unknown;
  refresh: () => void;
}) {
  return (
    <Alert variant="error" data-presentation="refresh">
      <CircleAlert aria-hidden="true" />
      <AlertDescription>
        <p>
          {copy.staleRuns(
            timeOfDay(new Date(readAt).toISOString()),
            errorMessage(error),
          )}
        </p>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="self-start"
          onClick={refresh}
        >
          {copy.refresh}
        </Button>
      </AlertDescription>
    </Alert>
  );
}

function ExecutionsNoMatches({ onClear }: { onClear: () => void }) {
  return (
    <EmptyState
      className="min-h-[362px] py-10"
      illustration={<RaccoonIllustration />}
      title={copy.noMatches}
      action={
        <Button type="button" variant="secondary" onClick={onClear}>
          {copy.clearFilters}
        </Button>
      }
    />
  );
}

function ExecutionsEmpty() {
  return (
    <EmptyState
      className="min-h-[362px] py-10"
      illustration={<RaccoonIllustration />}
      title={copy.empty}
      action={
        <Button asChild size="sm">
          <Link href={routes.workflows}>{copy.runAWorkflow}</Link>
        </Button>
      }
    />
  );
}
