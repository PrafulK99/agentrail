'use client';

import {
  keepPreviousData,
  useQuery,
  type QueryKey,
} from '@tanstack/react-query';
import { MAX_PAGE_SIZE } from './workspace-scope';

/** One page of a page-number table, as every such route answers it. */
export interface TablePage<Item> {
  readonly items: readonly Item[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

/**
 * How long a page read counts as fresh. Coming back to a table, or remounting
 * it, within this reads nothing; a write that changes the list invalidates it
 * at once.
 */
export const TABLE_PAGE_STALE_MS = 30_000;

/** The page and page size a page-number route reads from the query string. */
export function pageQuery(page: number, pageSize: number) {
  return new URLSearchParams({
    page: String(page),
    pageSize: String(pageSize),
  });
}

/**
 * The one page of a table on screen: one request per page, with its page,
 * page size and filters in `queryKey`. The page shown stays on screen while
 * the next is read, so the table does not flash empty, and a returning tab
 * does not read it again. `poll` says how often to read the shown page again,
 * from what it holds: a table showing a run or scan that has not ended does.
 */
export function useTablePage<Page extends TablePage<unknown>>(input: {
  readonly queryKey: QueryKey;
  readonly enabled: boolean;
  readonly read: (signal: AbortSignal) => Promise<Page>;
  readonly poll?: (page: Page) => number | false;
}) {
  const { poll } = input;
  return useQuery({
    queryKey: input.queryKey,
    enabled: input.enabled,
    queryFn: ({ signal }) => input.read(signal),
    staleTime: TABLE_PAGE_STALE_MS,
    refetchOnWindowFocus: false,
    placeholderData: keepPreviousData,
    ...(poll === undefined
      ? {}
      : {
          refetchInterval: (query: { state: { data: Page | undefined } }) =>
            query.state.data === undefined ? false : poll(query.state.data),
        }),
  });
}

/**
 * Every row of a list a picker offers whole (every tag, every topic, every
 * starter): the first page says how many there are, and the pages after it
 * are read together. Tables never do this; they read the page on screen.
 */
export async function readEveryPage<Item>(
  read: (page: number, pageSize: number) => Promise<TablePage<Item>>,
): Promise<Item[]> {
  const first = await read(1, MAX_PAGE_SIZE);
  const pageCount = Math.ceil(first.total / MAX_PAGE_SIZE);
  const rest = await Promise.all(
    Array.from({ length: Math.max(0, pageCount - 1) }, (_, index) =>
      read(index + 2, MAX_PAGE_SIZE),
    ),
  );
  return [first, ...rest].flatMap((page) => page.items);
}
