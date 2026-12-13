import type { SIMULATION_ANALYTICS_INTERVALS } from '@agentrail/contracts';

/**
 * Days, weeks and months as PostgreSQL's `date_trunc` cuts them in UTC, so
 * every count or rate given per period means the same period.
 *
 * PURE: no database, no clock.
 */

export type PeriodInterval = (typeof SIMULATION_ANALYTICS_INTERVALS)[number];

/**
 * Each period from the window's start, or the first period seen, to its end,
 * or the last period seen -- so a period with no runs is still a period, and
 * a change is always from the period just before.
 */
export function timelineOf(
  window: {
    readonly interval?: PeriodInterval | undefined;
    readonly from?: Date | undefined;
    readonly to?: Date | undefined;
  },
  seen: readonly Date[],
): Date[] {
  const { interval } = window;
  if (interval === undefined) return [];
  const times = seen.map((period) => period.getTime());
  const first =
    window.from === undefined
      ? times.length === 0
        ? undefined
        : Math.min(...times)
      : periodStart(window.from, interval).getTime();
  const last =
    window.to === undefined
      ? times.length === 0
        ? undefined
        : Math.max(...times)
      : periodStart(new Date(window.to.getTime() - 1), interval).getTime();
  if (first === undefined || last === undefined) return [];
  const timeline: Date[] = [];
  for (
    let at = new Date(first);
    at.getTime() <= last;
    at = nextPeriod(at, interval)
  ) {
    timeline.push(at);
  }
  return timeline;
}

/** The period holding `at`, as PostgreSQL's `date_trunc` in UTC: weeks start on Monday. */
function periodStart(at: Date, interval: PeriodInterval): Date {
  const year = at.getUTCFullYear();
  const month = at.getUTCMonth();
  const day = at.getUTCDate();
  switch (interval) {
    case 'day':
      return new Date(Date.UTC(year, month, day));
    case 'week':
      return new Date(Date.UTC(year, month, day - ((at.getUTCDay() + 6) % 7)));
    case 'month':
      return new Date(Date.UTC(year, month, 1));
  }
}

function nextPeriod(at: Date, interval: PeriodInterval): Date {
  switch (interval) {
    case 'day':
      return new Date(
        Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() + 1),
      );
    case 'week':
      return new Date(
        Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() + 7),
      );
    case 'month':
      return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1));
  }
}
