import { InvariantViolationError } from '../../errors/index.js';

/**
 * Where a running attempt's log so far is kept: the runner writes it there
 * while the agent works and removes it once the ending is accepted. Named
 * here, once, for the claim that hands it out and the route that reads it.
 */
export function livePrefixOf(runId: string, executionId: string): string {
  return `live/${runId}/${executionId}/`;
}

/**
 * The files that hold a running attempt's log, in order.
 *
 * The runner writes one file per minute of output, again and again as the
 * minute fills, each named by the lines it holds: `<first>-<last>.jsonl`. A
 * minute's newest file is the one with the highest `<last>`, and holds every
 * line of the ones before it. Every minute is read, as `/logs` reads its whole
 * stream: a result is shown by its call's kind, and its call may be in any
 * earlier minute.
 */
export function liveFilesToRead(keys: readonly string[]): string[] {
  const newest = new Map<number, { key: string; last: number }>();
  for (const key of keys) {
    const match = /\/(\d+)-(\d+)\.jsonl$/.exec(key);
    // Only the runner writes under a live prefix, and only these names.
    if (match === null) {
      throw new InvariantViolationError(`a live log holds a file named ${key}`);
    }
    const first = Number(match[1]);
    const last = Number(match[2]);
    const seen = newest.get(first);
    if (seen === undefined || seen.last < last)
      newest.set(first, { key, last });
  }
  return [...newest.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, file]) => file.key);
}
