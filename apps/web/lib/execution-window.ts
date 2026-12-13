export type ExecutionDateRange = 'today' | '7d' | '30d';

/**
 * Today is the local calendar day of `now`. Seven and thirty days include
 * that day and the calendar days before it, through the start of the first
 * one. `to` is the start of the next day, and the list treats it as exclusive,
 * so a run later the same day still counts. No range is the whole list.
 */
export function executionWindow(
  range: ExecutionDateRange | undefined,
  now: number,
): { from?: string; to?: string } {
  if (range === undefined) return {};
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  if (range === '7d') start.setDate(start.getDate() - 6);
  if (range === '30d') start.setDate(start.getDate() - 29);
  const end = new Date(now);
  end.setHours(0, 0, 0, 0);
  end.setDate(end.getDate() + 1);
  return { from: start.toISOString(), to: end.toISOString() };
}
