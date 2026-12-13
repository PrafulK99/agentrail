'use client';

import { useCallback, useState } from 'react';
import { useLocationSearch, useReplaceSearchParams } from '../../lib/url-state';
import {
  DEFAULT_PAGE_SIZE,
  DEFAULT_FILTERS,
  journeyFilterParams,
  journeyListQuery,
  readJourneyFilters,
  readPage,
  readPageSize,
  type JourneyListFilters,
  type JourneyPageSize,
} from './filters';

// Search, filters and the page live in the URL, so a view of the list can
// be shared. Any change to what is listed starts again from its first page.
export function useJourneyFilters() {
  const params = useLocationSearch();
  const replaceParams = useReplaceSearchParams();
  const filters = readJourneyFilters(params);
  const page = readPage(params);
  const pageSize = readPageSize(params);
  // A range is counted from the day the list was opened.
  const [today] = useState(() => new Date());
  const query = journeyListQuery(filters, today);

  const write = useCallback(
    (changes: Record<string, string | undefined>) => {
      replaceParams(changes);
    },
    [replaceParams],
  );

  const setFilters = useCallback(
    (next: JourneyListFilters) => {
      // The search box keeps what was typed, spaces included.
      write({
        ...journeyFilterParams(next),
        q: next.q.trim() ? next.q : undefined,
        page: undefined,
      });
    },
    [write],
  );

  const update = useCallback(
    (changes: Partial<JourneyListFilters>) =>
      setFilters({ ...filters, ...changes }),
    [filters, setFilters],
  );

  const clear = useCallback(() => setFilters(DEFAULT_FILTERS), [setFilters]);

  const setPage = useCallback(
    (next: number) => write({ page: next > 1 ? String(next) : undefined }),
    [write],
  );

  const setPageSize = useCallback(
    (next: JourneyPageSize) =>
      write({
        pageSize: next === DEFAULT_PAGE_SIZE ? undefined : String(next),
        page: undefined,
      }),
    [write],
  );

  return {
    filters,
    query,
    page,
    pageSize,
    update,
    clear,
    setPage,
    setPageSize,
  };
}
