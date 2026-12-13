import type { DatabaseExecutor, DatabaseRuntime } from '@agentrail/db';

/** Which rows of the matching set one page holds. */
export interface PageWindow {
  readonly limit: number;
  readonly offset: number;
}

export interface NumberedPage<Row> {
  readonly rows: Row[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

/**
 * One page of a page-number table and how many rows match, read in one
 * repeatable-read snapshot so the total and the rows agree: a run launched
 * between the two statements is in neither or both.
 *
 * `rows` and `total` must apply the same filters. Each repository builds both
 * from one function that applies the scope and the filters, and orders its
 * rows with a final tie-break on a unique column so pages never overlap. A
 * page past the last reads no rows and still counts the true total.
 */
export function readNumberedPage<Row>(
  db: DatabaseRuntime['db'],
  request: { readonly page: number; readonly pageSize: number },
  read: {
    readonly rows: (
      executor: DatabaseExecutor,
      window: PageWindow,
    ) => Promise<Row[]>;
    readonly total: (executor: DatabaseExecutor) => Promise<number>;
  },
): Promise<NumberedPage<Row>> {
  const window = {
    limit: request.pageSize,
    offset: (request.page - 1) * request.pageSize,
  };
  return db
    .transaction()
    .setIsolationLevel('repeatable read')
    .setAccessMode('read only')
    .execute(async (tx) => {
      const rows = await read.rows(tx, window);
      const total = await read.total(tx);
      return {
        rows,
        total,
        page: request.page,
        pageSize: request.pageSize,
      };
    });
}
