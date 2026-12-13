import {
  PR_CHECK_CONCLUSIONS,
  type PrCheckConclusion,
  type PrCheckSummary,
} from '@agentrail/contracts';
import type { TrendPoint, TrendSeries } from '@agentrail/ui/components/chart';
import { prChecksCopy as copy } from './copy';

const CHART_DAYS = 14;

// The chart's palette has no red: failure takes the warning colour.
const CONCLUSION_COLORS: Record<PrCheckConclusion, TrendSeries['color']> = {
  success: 3,
  failure: 4,
  neutral: 5,
  skipped: 2,
};

export const conclusionSeries: readonly TrendSeries[] =
  PR_CHECK_CONCLUSIONS.map((conclusion) => ({
    key: conclusion,
    label: copy.conclusions[conclusion],
    color: CONCLUSION_COLORS[conclusion],
  }));

const dayLabel = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
});

function dayKey(at: Date) {
  return `${String(at.getFullYear())}-${String(at.getMonth())}-${String(at.getDate())}`;
}

// The start of the chart's first local day: 13 days before `now`'s day.
export function chartStart(now: Date) {
  return new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - (CHART_DAYS - 1),
  );
}

// The last 14 local days up to `now`, oldest first, each with how many checks
// opened that day ended in each conclusion. A check still running has no
// conclusion and is not counted.
export function checksPerDay(
  checks: readonly PrCheckSummary[],
  now: Date,
): TrendPoint[] {
  const days = Array.from({ length: CHART_DAYS }, (_, index) => {
    const day = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() - (CHART_DAYS - 1 - index),
    );
    const values: Record<PrCheckConclusion, number> = {
      success: 0,
      failure: 0,
      neutral: 0,
      skipped: 0,
    };
    return { key: dayKey(day), label: dayLabel.format(day), values };
  });
  const byKey = new Map(days.map((day) => [day.key, day.values]));
  for (const check of checks) {
    if (check.conclusion === null) continue;
    const values = byKey.get(dayKey(new Date(check.checkedAt)));
    if (values) values[check.conclusion] += 1;
  }
  return days.map(({ label, values }) => ({ label, values }));
}
