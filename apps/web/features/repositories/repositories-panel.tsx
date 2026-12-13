'use client';

import { CircleAlert, ListFilter } from 'lucide-react';
import { Button } from '@agentrail/ui/components/button';
import { CountBadge } from '@agentrail/ui/components/count-badge';
import { Input } from '@agentrail/ui/components/input';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@agentrail/ui/components/popover';
import { StatusPill } from '@agentrail/ui/components/status-pill';
import type { StarterRepository, Tag } from '@agentrail/contracts';
import { Alert, AlertDescription } from '@agentrail/ui/components/alert';
import { TablePagination } from '@agentrail/ui/components/pagination';
import { TableFrame } from '@agentrail/ui/components/table';
import { useStarterRepositories } from '../../api/simulations/queries';
import { useAllTags } from '../../api/tags/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure } from '../../lib/api-error-message';
import { pageSlice } from '../../lib/page-window';
import { useDebouncedSearch } from '../../lib/url-state';
import { repositoryCopy as copy } from './copy';
import {
  compareStackIds,
  describeStack,
  displayTags,
  filterByStack,
  sortRepositories,
} from './model';
import {
  RepositoriesEmpty,
  RepositoriesError,
  RepositoriesLoading,
} from './repository-states';
import {
  RepositorySortMenu,
  RepositoryTable,
  StackFilter,
  type RepositoryTableRow,
} from './repository-table';
import { useRepositoryFilters } from './use-repository-filters';

export function RepositoriesPanel() {
  const filters = useRepositoryFilters();
  const query = useStarterRepositories();
  const tags = useAllTags();
  const blocked = hasBlockingQueryError(query);

  if (query.data === undefined) {
    return blocked ? (
      <RepositoriesError
        retry={() => {
          void query.refetch();
        }}
      />
    ) : (
      <RepositoriesLoading />
    );
  }

  return (
    <RepositoriesLoaded
      starters={query.data}
      tags={tags.data ?? []}
      refreshError={query.isError ? query.error : undefined}
      refetch={() => {
        void query.refetch();
      }}
      filters={filters}
    />
  );
}

function RepositoriesLoaded({
  starters,
  tags,
  refreshError,
  refetch,
  filters,
}: {
  starters: readonly StarterRepository[];
  tags: readonly Tag[];
  refreshError: unknown;
  refetch: () => void;
  filters: ReturnType<typeof useRepositoryFilters>;
}) {
  const rows = starters.map((starter) => toRow(starter, tags));
  const stacks = stackCounts(rows);
  const stack = knownStack(filters.stack, stacks);
  const [searchDraft, setSearchDraft] = useDebouncedSearch(
    filters.search,
    filters.changeSearch,
  );
  const search = filters.search.trim().toLowerCase();
  const shown = sortRepositories(
    filterByStack(rows, stack).filter(
      (row) =>
        row.name.toLowerCase().includes(search) ||
        row.starter.url.toLowerCase().includes(search),
    ),
    filters.sort,
  );
  const page = pageSlice(shown, filters.page, filters.pageSize);
  const ready = starters.filter((starter) => starter.state === 'ready').length;
  const failed = starters.filter((starter) => starter.state === 'failed');
  const activeFilters = stack !== undefined ? 1 : 0;

  function clearFilters() {
    setSearchDraft('');
    filters.clear();
  }

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <h1 className="sr-only">{copy.title}</h1>
      {refreshError !== undefined ? (
        <RequestError
          error={refreshError}
          message={readFailure(refreshError, copy.refreshFailed)}
          presentation="refresh"
          retry={refetch}
        />
      ) : null}
      {failed.map((starter) => (
        <SetupFailed key={starter.id} starter={starter} />
      ))}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span data-tour="prepared">
          <ReadyCount
            ready={ready}
            total={starters.length}
            failed={failed.length > 0}
          />
        </span>
        <div className="flex items-center gap-2">
          <Input
            type="search"
            controlSize="compact"
            className="w-60"
            placeholder={copy.search}
            aria-label={copy.search}
            value={searchDraft}
            onChange={(event) => setSearchDraft(event.currentTarget.value)}
          />
          <Popover>
            <PopoverTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                aria-label={
                  activeFilters > 0
                    ? `${copy.filter}, ${copy.filterActive(activeFilters)}`
                    : copy.filter
                }
              >
                <ListFilter data-icon="inline-start" aria-hidden="true" />
                {copy.filter}
                {activeFilters > 0 ? (
                  <CountBadge variant="active" aria-hidden="true">
                    {activeFilters}
                  </CountBadge>
                ) : null}
              </Button>
            </PopoverTrigger>
            <PopoverContent
              align="end"
              className="flex w-72 flex-col items-start gap-3"
            >
              <StackFilter
                stacks={stacks}
                value={stack}
                total={starters.length}
                onChange={filters.changeStack}
              />
              <RepositorySortMenu
                value={filters.sort}
                onChange={filters.changeSort}
              />
            </PopoverContent>
          </Popover>
        </div>
      </div>
      <div className="flex min-w-0 flex-col">
        {starters.length === 0 ? (
          <RepositoriesEmpty />
        ) : (
          <TableFrame data-tour="starters" className="rounded-md">
            <RepositoryTable rows={page.items} />
            {shown.length > 0 ? (
              <TablePagination
                page={page.page}
                pageCount={page.pageCount}
                rowsPerPage={filters.pageSize}
                rowsPerPageOptions={[...filters.pageSizes]}
                range={page.range}
                totalItems={shown.length}
                onPageChange={(nextPage) =>
                  filters.paginate({ page: nextPage })
                }
                onRowsPerPageChange={(nextPageSize) =>
                  filters.paginate({ pageSize: nextPageSize })
                }
              />
            ) : (
              <div className="flex flex-col items-center gap-3 px-3 py-10 text-center">
                <p className="text-sm text-muted-foreground">
                  {search ? copy.noMatches : copy.emptyStack}
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={clearFilters}
                >
                  {copy.clearFilters}
                </Button>
              </div>
            )}
          </TableFrame>
        )}
      </div>
    </div>
  );
}

function ReadyCount({
  ready,
  total,
  failed,
}: {
  ready: number;
  total: number;
  failed: boolean;
}) {
  const allReady = total > 0 && ready === total;
  return (
    <StatusPill
      tone={
        allReady
          ? 'success'
          : failed
            ? 'error'
            : total > 0
              ? 'warning'
              : 'neutral'
      }
      className="bg-transparent p-0 font-normal text-muted-foreground"
    >
      {copy.summary(total, ready)}
    </StatusPill>
  );
}

function SetupFailed({ starter }: { starter: StarterRepository }) {
  return (
    <Alert variant="error" className="items-center">
      <CircleAlert aria-hidden="true" />
      <AlertDescription className="flex-row items-center justify-between gap-3 leading-[18px]">
        <span>{copy.setupFailed(starter.displayName)}</span>
      </AlertDescription>
    </Alert>
  );
}

function toRow(
  starter: StarterRepository,
  tags: readonly Tag[],
): RepositoryTableRow {
  const stack = describeStack(starter.frameworks);
  return {
    starter,
    name: starter.displayName,
    stackId: stack.id,
    stackLabel: stack.label,
    stackText: stack.text,
    domain: stack.domain,
    state: starter.state,
    tags: displayTags(starter.tags, tags, undefined),
  };
}

function stackCounts(rows: readonly RepositoryTableRow[]) {
  const counts = new Map<
    string,
    { id: string; label: string; domain: string | undefined; count: number }
  >();
  for (const row of rows) {
    const current = counts.get(row.stackId);
    if (current) {
      current.count += 1;
    } else {
      counts.set(row.stackId, {
        id: row.stackId,
        label: row.stackLabel,
        domain: row.domain,
        count: 1,
      });
    }
  }
  return [...counts.values()].sort(
    (left, right) =>
      compareStackIds(left.id, right.id) ||
      left.label.localeCompare(right.label),
  );
}

function knownStack(
  stack: string | undefined,
  stacks: readonly { id: string }[],
) {
  if (stack === undefined) return undefined;
  return stacks.some((item) => item.id === stack) ? stack : undefined;
}
