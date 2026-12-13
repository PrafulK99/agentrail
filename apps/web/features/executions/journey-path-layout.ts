import type { JourneyReport, ReportEntry } from './journey-report';

/**
 * Where the Path draws each chip:
 * each stretch of steps in one stage is a row, and a row hangs from the
 * column of the last chip of the row before. A row that does not fit from
 * there starts at the left, and one longer than the card wraps onto further
 * lines. Positions are in columns and lines; the card turns them into pixels.
 */

export interface PathChip {
  /** The step's place in the report's `order`. */
  index: number;
  column: number;
  line: number;
}

export interface PathRow {
  entry: ReportEntry;
  /** The line the row's label sits on: its first. */
  line: number;
  chips: PathChip[];
}

export function pathRows(report: JourneyReport, columns: number): PathRow[] {
  const rows: PathRow[] = [];
  let line = 0;
  let column = 0;
  for (const entry of report.entries) {
    const from = column + entry.steps.length <= columns ? column : 0;
    const chips = entry.steps.map((index, place) => ({
      index,
      column: (from + place) % columns,
      line: line + Math.floor((from + place) / columns),
    }));
    rows.push({ entry, line, chips });
    const last = chips.at(-1);
    line = (last?.line ?? line) + 1;
    column = last?.column ?? 0;
  }
  return rows;
}
