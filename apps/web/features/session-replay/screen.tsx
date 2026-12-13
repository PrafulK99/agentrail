'use client';

import { useCallback, useMemo, useState } from 'react';
import Link from 'next/link';
import { CircleAlert, RotateCcw, Search } from 'lucide-react';
import { SEARCH_TEXT_MAX_LENGTH } from '@agentrail/contracts';
import { Alert, AlertDescription } from '@agentrail/ui/components/alert';
import { Button } from '@agentrail/ui/components/button';
import { EmptyState } from '@agentrail/ui/components/empty-state';
import { Input } from '@agentrail/ui/components/input';
import { Pager } from '@agentrail/ui/components/pagination';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import type { ExecutionFilters } from '../../api/simulations/keys';
import { useExecutionPage } from '../../api/simulations/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { apiCopy } from '../../copy/api';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import { SlowLoading } from '../../components/feedback/slow-loading';
import { errorMessage } from '../../lib/api-error-message';
import { executionWindow } from '../../lib/execution-window';
import { useOrganization } from '../../lib/organization-context';
import { useTableWindow } from '../../lib/page-window';
import { routes } from '../../lib/routes';
import {
  useDebouncedSearch,
  useLocationSearch,
  useReplaceSearchParams,
} from '../../lib/url-state';
import {
  ActiveFilters,
  ExecutionFilterSheet,
} from '../executions/execution-filter-sheet';
import {
  executionFilterParams,
  hasExecutionFilters,
  readExecutionFilters,
} from '../executions/filters';
import { timeOfDay } from '../executions/format';
import {
  DEFAULT_EXECUTION_PAGE_SIZE,
  executionRange,
} from '../executions/list-model';
import { sessionReplayCopy as copy } from './copy';
import { RecordingsList } from './recordings-table';

/** The Session replay page: one list, its filters, search and page in the URL. */
export function SessionReplayScreen() {
  const { organization, workspace } = useOrganization();
  return (
    <div
      key={`${organization.id}:${workspace.id}`}
      className="mx-auto w-full max-w-[1280px] min-w-0"
    >
      <RecordingsPanel />
    </div>
  );
}

function readPage(value: string | null) {
  if (value === null || !/^[1-9]\d*$/.test(value)) return 1;
  return Number(value);
}

/**
 * The workspace's runs with a browser recording, a page at a time, with the
 * run filters and search the Executions list has. A row opens the recorded
 * attempt on its run's Journey tab.
 */
function RecordingsPanel() {
  const params = useLocationSearch();
  const replaceParams = useReplaceSearchParams();
  const filters = useMemo(() => readExecutionFilters(params), [params]);
  const search = (params.get('q') ?? '').trim();
  const dateRange = executionRange(params.get('range'));
  const [openedAt] = useState(() => Date.now());
  const dates = executionWindow(dateRange, openedAt);
  const page = readPage(params.get('page'));
  const list = useExecutionPage({
    filters,
    search,
    page,
    pageSize: DEFAULT_EXECUTION_PAGE_SIZE,
    window: dates,
    recording: 'browser',
  });
  const blocked = hasBlockingQueryError(list);
  const clamp = useCallback(
    (next: number) =>
      replaceParams({ page: next <= 1 ? undefined : String(next) }),
    [replaceParams],
  );
  const window = useTableWindow({
    page,
    pageSize: DEFAULT_EXECUTION_PAGE_SIZE,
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
      <div className="flex flex-wrap items-center justify-between gap-3">
        {loaded === undefined ? (
          <span role="status">
            <span className="sr-only">{copy.counting}</span>
            <Skeleton aria-hidden="true" className="h-4 w-24" />
          </span>
        ) : (
          <p className="text-[13px] text-muted-foreground">
            {copy.count(loaded.data.total)}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <SearchField
            committed={params.get('q') ?? ''}
            onCommit={(next) =>
              write({ q: next.length > 0 ? next : undefined, page: undefined })
            }
          />
          <ExecutionFilterSheet
            filters={filters}
            dateRange={dateRange}
            onApply={(next) =>
              write({
                ...executionFilterParams(next.filters),
                range: next.range,
                page: undefined,
              })
            }
          />
        </div>
      </div>
      <ActiveFilters
        filters={filters}
        dateRange={dateRange}
        onFiltersChange={writeFilters}
        onRangeClear={() => write({ range: undefined, page: undefined })}
        onClear={clearAll}
        searching={search.length > 0}
      />
      {blocked ? (
        <EmptyState
          role="alert"
          className="mx-auto min-h-[362px] max-w-[600px] py-16"
          illustration={<RaccoonIllustration />}
          title={copy.unavailableTitle}
          description={errorMessage(list.error)}
          action={
            <Button type="button" variant="secondary" onClick={retry}>
              <RotateCcw aria-hidden="true" />
              {apiCopy.retry}
            </Button>
          }
        />
      ) : loaded === undefined ? (
        <>
          <RecordingsList recordings={[]} loading />
          <div className="px-3 py-2">
            <SlowLoading label={copy.loading} />
          </div>
        </>
      ) : (
        <>
          {list.isError ? (
            <Alert variant="error" data-presentation="refresh">
              <CircleAlert aria-hidden="true" />
              <AlertDescription>
                <p>
                  {copy.stale(
                    timeOfDay(new Date(list.dataUpdatedAt).toISOString()),
                    errorMessage(list.error),
                  )}
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="self-start"
                  onClick={retry}
                >
                  {copy.refresh}
                </Button>
              </AlertDescription>
            </Alert>
          ) : null}
          {loaded.data.total === 0 ? (
            <EmptyState
              className="min-h-[362px] py-10"
              illustration={<RaccoonIllustration />}
              title={filtered ? copy.noMatches : copy.empty}
              action={
                filtered ? (
                  <Button type="button" variant="secondary" onClick={clearAll}>
                    {copy.clearFilters}
                  </Button>
                ) : (
                  <Button asChild size="sm">
                    <Link href={routes.workflows}>{copy.runAWorkflow}</Link>
                  </Button>
                )
              }
            />
          ) : (
            <>
              <RecordingsList recordings={loaded.data.items} loading={false} />
              <div className="flex items-center justify-end px-3 py-2">
                <Pager
                  index={loaded.window.page}
                  count={loaded.window.pageCount}
                  label={copy.pager(
                    loaded.window.page,
                    loaded.window.pageCount,
                  )}
                  previousLabel={copy.previousPage}
                  nextLabel={copy.nextPage}
                  onPrevious={() => clamp(loaded.window.page - 1)}
                  onNext={() => clamp(loaded.window.page + 1)}
                />
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

// The field answers each key at once; the search is sent once typing rests.
function SearchField({
  committed,
  onCommit,
}: {
  committed: string;
  onCommit: (value: string) => void;
}) {
  const [draft, setDraft] = useDebouncedSearch(committed, onCommit);
  return (
    <div className="relative w-[240px] max-w-full">
      <Search
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[var(--color-text-placeholder)]"
      />
      <Input
        controlSize="compact"
        aria-label={copy.search}
        placeholder={copy.search}
        // The API refuses a longer search, which would replace the page.
        maxLength={SEARCH_TEXT_MAX_LENGTH}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        className="pl-8"
      />
    </div>
  );
}
