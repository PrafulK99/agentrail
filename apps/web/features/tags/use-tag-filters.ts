'use client';

import { useCallback, useMemo } from 'react';
import { useLocationSearch, useReplaceSearchParams } from '../../lib/url-state';
import type { TagSort } from './model';

const sorts = ['used', 'asks', 'runs', 'name'] as const;
const pageSizes = [5, 10, 20] as const;

const DEFAULT_SORT: TagSort = 'used';
const DEFAULT_PAGE = 1;
const DEFAULT_PAGE_SIZE = 10;

function pick<T extends string>(value: string | null, options: readonly T[]) {
  return options.find((option) => option === value);
}

function positiveInteger(value: string | null) {
  if (value === null) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

// Group, sort, page and page size live in the URL, so a view can be shared.
export function useTagFilters() {
  const params = useLocationSearch();
  const replaceParams = useReplaceSearchParams();
  const sort = pick(params.get('sort'), sorts) ?? DEFAULT_SORT;
  const page = positiveInteger(params.get('page')) ?? DEFAULT_PAGE;
  const requestedPageSize = positiveInteger(params.get('perPage'));
  const pageSize =
    pageSizes.find((size) => size === requestedPageSize) ?? DEFAULT_PAGE_SIZE;
  const group = params.get('group') ?? undefined;

  const changeSort = useCallback(
    (next: TagSort) => {
      replaceParams({
        sort: next === DEFAULT_SORT ? undefined : next,
        page: undefined,
      });
    },
    [replaceParams],
  );

  const changeGroup = useCallback(
    (next: string | undefined) => {
      replaceParams({ group: next, page: undefined });
    },
    [replaceParams],
  );

  const paginate = useCallback(
    (next: { page?: number; pageSize?: number }) => {
      const nextPageSize =
        pageSizes.find((size) => size === next.pageSize) ?? pageSize;
      const nextPage = next.pageSize === undefined ? (next.page ?? page) : 1;
      replaceParams({
        page: nextPage === DEFAULT_PAGE ? undefined : String(nextPage),
        perPage:
          nextPageSize === DEFAULT_PAGE_SIZE ? undefined : String(nextPageSize),
      });
    },
    [page, pageSize, replaceParams],
  );

  return useMemo(
    () => ({
      sort,
      page,
      pageSize,
      pageSizes,
      group,
      changeSort,
      changeGroup,
      paginate,
    }),
    [sort, page, pageSize, group, changeSort, changeGroup, paginate],
  );
}
