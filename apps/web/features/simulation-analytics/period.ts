export type PeriodKey = 'week' | 'month' | 'quarter';

const DAY = 24 * 60 * 60 * 1000;

/**
 * Where a period starts and how its points are cut, in UTC. Weekly periods
 * start on a Monday, as the API's weeks do, so the first point is a whole
 * week; the last is the week to date.
 */
export function periodWindow(
  key: PeriodKey,
  now: Date,
): { from: Date; interval: 'day' | 'week' } {
  const today = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  );
  if (key === 'week')
    return { from: new Date(today - 6 * DAY), interval: 'day' };
  const monday = today - ((now.getUTCDay() + 6) % 7) * DAY;
  const weeks = key === 'month' ? 3 : 12;
  return { from: new Date(monday - weeks * 7 * DAY), interval: 'week' };
}

/** A period's first day as the axis shows it: "Nov 2". */
export function periodLabel(period: string) {
  return new Date(period).toLocaleDateString('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
  });
}

/**
 * Every period start from the filter's first day to its last, cut the way
 * the API cuts its timeline (UTC; weeks start on a Monday). The API sends
 * only periods with runs, so the chosen-share card lays its points on this
 * axis to cover the filter's whole range rather than the periods it got.
 */
export function periodAxis(
  from: string,
  to: string,
  interval: 'day' | 'week',
): string[] {
  const start = new Date(from);
  const day = Date.UTC(
    start.getUTCFullYear(),
    start.getUTCMonth(),
    start.getUTCDate(),
  );
  const first =
    interval === 'day' ? day : day - ((start.getUTCDay() + 6) % 7) * DAY;
  const step = interval === 'day' ? DAY : 7 * DAY;
  const end = Date.parse(to);
  const axis: string[] = [];
  for (let at = first; at <= end; at += step)
    axis.push(new Date(at).toISOString());
  return axis;
}
