/**
 * A `[from, to)` span of `first_received_at` whose journeys a Free
 * organization over its monthly event allowance cannot see.
 * Events are still ingested and
 * linked; only customer journey reads leave these journeys out.
 */
export interface HiddenJourneyWindow {
  readonly from: Date;
  readonly to: Date;
}

/**
 * Whether a journey that first received at this instant is hidden. A journey
 * with no first receipt is never hidden, as the SQL filters read it.
 */
export function isHiddenJourney(
  firstReceivedAt: Date | null,
  windows: readonly HiddenJourneyWindow[],
): boolean {
  if (firstReceivedAt === null) return false;
  const at = firstReceivedAt.getTime();
  return windows.some(
    (window) => at >= window.from.getTime() && at < window.to.getTime(),
  );
}
