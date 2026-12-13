/**
 * PostgreSQL takes at most 65,535 bind parameters in one statement: its wire
 * protocol counts them in 16 bits. A first fill writes thousands of facts and
 * evidence rows (7,482 facts × 12 columns in the 2026-11-04 local run), so a
 * bulk insert is split into statements that each stay under the limit. This
 * is PostgreSQL's limit, not a tunable: the rows per statement follow from
 * the row's column count.
 */
const POSTGRES_MAX_BIND_PARAMETERS = 65_535;

/** The rows, in order, split so each statement stays under the limit. */
export function statementChunks<Row extends object>(
  rows: readonly Row[],
): Row[][] {
  const first = rows[0];
  if (first === undefined) return [];
  const columns = Math.max(1, Object.keys(first).length);
  const perStatement = Math.floor(POSTGRES_MAX_BIND_PARAMETERS / columns);
  const chunks: Row[][] = [];
  for (let start = 0; start < rows.length; start += perStatement) {
    chunks.push(rows.slice(start, start + perStatement));
  }
  return chunks;
}
