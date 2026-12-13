import type {
  SimulationNetworkRow,
  SimulationRenderedRow,
} from '@agentrail/contracts';

export type TimelineEntry =
  | { readonly kind: 'log'; readonly row: SimulationRenderedRow }
  | { readonly kind: 'network'; readonly row: SimulationNetworkRow };

/**
 * When it began: a line is written when its exchange or connection ends,
 * which can be long after the step that started it.
 */
function networkTime(row: SimulationNetworkRow): number {
  return Date.parse(row.startedAt);
}

/**
 * The agent's rows with the network record placed among them by time. The log
 * is read a page at a time, so a network row is placed only once a
 * loaded row comes after it; until `logComplete`, what is later than every
 * loaded row waits for the next page rather than landing at the end.
 */
export function placeNetwork(
  rows: readonly SimulationRenderedRow[],
  network: readonly SimulationNetworkRow[],
  logComplete: boolean,
): TimelineEntry[] {
  const pending = [...network].sort((a, b) => networkTime(a) - networkTime(b));
  const entries: TimelineEntry[] = [];
  let next = 0;
  for (const row of rows) {
    const at = Date.parse(row.at);
    for (
      let held = pending[next];
      held !== undefined && networkTime(held) <= at;
      held = pending[next]
    ) {
      entries.push({ kind: 'network', row: held });
      next += 1;
    }
    entries.push({ kind: 'log', row });
  }
  if (logComplete) {
    for (const row of pending.slice(next)) {
      entries.push({ kind: 'network', row });
    }
  }
  return entries;
}
