'use client';

import { useCallback, useMemo } from 'react';
import { useLocationSearch, useReplaceSearchParams } from '../../lib/url-state';

const pageSizes = [5, 10, 20] as const;

const DEFAULT_PAGE = 1;
const DEFAULT_PAGE_SIZE = 10;

function positiveInteger(value: string | null) {
  if (value === null) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

// Page and page size live in the URL, so a view can be shared.
export function useTopicFilters() {
  const params = useLocationSearch();
  const replaceParams = useReplaceSearchParams();
  const page = positiveInteger(params.get('page')) ?? DEFAULT_PAGE;
  const requestedPageSize = positiveInteger(params.get('perPage'));
  const pageSize =
    pageSizes.find((size) => size === requestedPageSize) ?? DEFAULT_PAGE_SIZE;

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
      page,
      pageSize,
      pageSizes,
      paginate,
    }),
    [page, pageSize, paginate],
  );
}
