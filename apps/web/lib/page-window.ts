'use client';

import { useEffect } from 'react';

export interface PageWindow {
  /** The page shown, between 1 and the last. */
  readonly page: number;
  readonly pageCount: number;
  /** `21–40`, the rows of the page shown, or `0–0` with none. */
  readonly range: string;
}

/**
 * Where a page sits in a table of `total` rows. `cap` is where a list stops
 * counting (journeys): a total above it offers pages only up to it.
 */
export function pageWindow(input: {
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
  /** How many rows the page shown holds. */
  readonly shown: number;
  readonly cap?: number;
}): PageWindow {
  const counted =
    input.cap === undefined ? input.total : Math.min(input.total, input.cap);
  const pageCount = Math.max(1, Math.ceil(counted / input.pageSize));
  const page = Math.min(Math.max(input.page, 1), pageCount);
  const start = (page - 1) * input.pageSize;
  return {
    page,
    pageCount,
    range:
      input.shown === 0
        ? '0–0'
        : `${(start + 1).toLocaleString()}–${(start + input.shown).toLocaleString()}`,
  };
}

/**
 * A page of a list held whole in the browser: the Repositories table, which
 * filters and sorts the starter catalogue by stack, a handful of rows.
 */
export function pageSlice<Item>(
  items: readonly Item[],
  page: number,
  pageSize: number,
): PageWindow & { readonly items: readonly Item[] } {
  const { page: shown } = pageWindow({
    page,
    pageSize,
    total: items.length,
    shown: 0,
  });
  const start = (shown - 1) * pageSize;
  const slice = items.slice(start, start + pageSize);
  return {
    ...pageWindow({
      page: shown,
      pageSize,
      total: items.length,
      shown: slice.length,
    }),
    items: slice,
  };
}

/**
 * Where the page read sits in its table, undefined before the first read,
 * and the table moved back to its last page when the total shrinks under the
 * page asked for. `query` is the table's page query.
 */
export function useTableWindow(input: {
  readonly page: number;
  readonly pageSize: number;
  readonly query: {
    readonly data:
      | { readonly total: number; readonly items: readonly unknown[] }
      | undefined;
    readonly isSuccess: boolean;
    readonly isPlaceholderData: boolean;
  };
  readonly onClamp: (page: number) => void;
}): PageWindow | undefined {
  const { data } = input.query;
  const window =
    data === undefined
      ? undefined
      : pageWindow({
          page: input.page,
          pageSize: input.pageSize,
          total: data.total,
          shown: data.items.length,
        });
  useClampedPage({
    requested: input.page,
    pageCount: window?.pageCount,
    settled: input.query.isSuccess && !input.query.isPlaceholderData,
    onClamp: input.onClamp,
  });
  return window;
}

/**
 * Moves a table back to its last page when the total shrinks under the page
 * asked for, as a filter or a deletion can, once the page read for it says
 * so. A placeholder page, still the previous request's, decides nothing.
 */
export function useClampedPage(input: {
  readonly requested: number;
  readonly pageCount: number | undefined;
  readonly settled: boolean;
  readonly onClamp: (page: number) => void;
}) {
  const { requested, pageCount, settled, onClamp } = input;
  useEffect(() => {
    if (!settled || pageCount === undefined || requested <= pageCount) return;
    onClamp(pageCount);
  }, [requested, pageCount, settled, onClamp]);
}
