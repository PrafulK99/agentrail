'use client';

import { useCallback, useMemo } from 'react';
import { useLocationSearch, useReplaceSearchParams } from '../../lib/url-state';
import type { RepositorySort } from './model';

const sorts = ['name', 'state', 'framework', 'prepared'] as const;
const pageSizes = [5, 10, 20] as const;

const DEFAULT_SORT: RepositorySort = 'name';
const DEFAULT_PAGE = 1;
const DEFAULT_PAGE_SIZE = 20;

function pick<T extends string>(value: string | null, options: readonly T[]) {
  return options.find((option) => option === value);
}

function positiveInteger(value: string | null) {
  if (value === null) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

// Sort, stack, page and page size live in the URL, so a view can be shared.
export function useRepositoryFilters() {
  const params = useLocationSearch();
  const replaceParams = useReplaceSearchParams();
  const sort = pick(params.get('sort'), sorts) ?? DEFAULT_SORT;
  const search = params.get('q') ?? '';
  const stack = params.get('stack') ?? undefined;
  const page = positiveInteger(params.get('page')) ?? DEFAULT_PAGE;
  const requestedPageSize = positiveInteger(params.get('perPage'));
  const pageSize =
    pageSizes.find((size) => size === requestedPageSize) ?? DEFAULT_PAGE_SIZE;

  const changeSort = useCallback(
    (next: RepositorySort) => {
      replaceParams({
        sort: next === DEFAULT_SORT ? undefined : next,
        page: undefined,
      });
    },
    [replaceParams],
  );

  const changeStack = useCallback(
    (next: string | undefined) => {
      replaceParams({ stack: next, page: undefined });
    },
    [replaceParams],
  );

  const changeSearch = useCallback(
    (next: string) => replaceParams({ q: next || undefined, page: undefined }),
    [replaceParams],
  );

  const clear = useCallback(
    () => replaceParams({ stack: undefined, q: undefined, page: undefined }),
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
      stack,
      search,
      page,
      pageSize,
      pageSizes,
      changeSort,
      changeStack,
      changeSearch,
      clear,
      paginate,
    }),
    [
      sort,
      stack,
      search,
      page,
      pageSize,
      changeSort,
      changeStack,
      changeSearch,
      clear,
      paginate,
    ],
  );
}
