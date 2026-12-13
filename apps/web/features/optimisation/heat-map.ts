import type {
  SimulationEfficiency,
  SimulationEfficiencyQuery,
} from '@agentrail/contracts';

import { optimisationCopy as copy } from './copy';

type Cell = SimulationEfficiency['cells'][number];
type Point = SimulationEfficiency['points'][number];
type Marker = SimulationEfficiency['markers'][number];

/** How dark a cell is, 0 lightest to 4 darkest. */
export type Level = 0 | 1 | 2 | 3 | 4;

/**
 * Each cell's shade: its median steps against
 * the other asks in the same column (one agent and model) and the same
 * group (asks with a workflow, or with none), from that column's fewest to
 * its most. No shade compares two columns, and a job is never shaded
 * against a choice. A column with one ask, or all asks equal, is lightest.
 */
export function levelsOf(cells: readonly Cell[]): Map<Cell, Level> {
  const levels = new Map<Cell, Level>();
  for (const cell of cells) {
    // A cell with no done run is blank and shades nothing.
    if (cell.medianSteps === null) continue;
    const values = cells.flatMap((one) =>
      one.agentModelId === cell.agentModelId &&
      one.workflowAsk === cell.workflowAsk &&
      one.medianSteps !== null
        ? [one.medianSteps]
        : [],
    );
    const low = Math.min(...values);
    const high = Math.max(...values);
    const level =
      high === low
        ? 0
        : Math.round((4 * (cell.medianSteps - low)) / (high - low));
    levels.set(cell, level as Level);
  }
  return levels;
}

/** One series of an ask and pair: a scenario version, workflow version and model served. */
export interface PanelSeries {
  readonly key: string;
  /** Its first point: what it started with. */
  readonly first: Point;
}

/** One period on the panel's chart: each series' point in it, and the fixes in it. */
export interface PanelPeriod {
  readonly period: string;
  /** By series key; a series with no done run in the period has none, never zero. */
  readonly points: Readonly<Record<string, Point>>;
  /** The recommendations that became Fixed in this period and are Fixed now. */
  readonly fixed: readonly string[];
}

export interface Panel {
  readonly series: readonly PanelSeries[];
  readonly periods: readonly PanelPeriod[];
}

/** A point's series, as the API's series key holds it. */
export function seriesKeyOf(point: Point): string {
  return [
    point.scenarioVersionId,
    point.workflowVersionId ?? 'none',
    point.modelServed,
  ].join('|');
}

/** The period a moment falls in, as the API cuts them: UTC, weeks from Monday. */
export function periodOf(
  at: Date,
  interval: SimulationEfficiencyQuery['interval'],
): Date {
  const day = new Date(
    Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()),
  );
  if (interval === 'day') return day;
  if (interval === 'week') {
    day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
    return day;
  }
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));
}

function nextPeriod(
  period: Date,
  interval: SimulationEfficiencyQuery['interval'],
): Date {
  const next = new Date(period);
  if (interval === 'day') next.setUTCDate(next.getUTCDate() + 1);
  else if (interval === 'week') next.setUTCDate(next.getUTCDate() + 7);
  else next.setUTCMonth(next.getUTCMonth() + 1);
  return next;
}

/**
 * Every period from an ask and pair's first point (or fix) to its last,
 * with each series kept apart, so a new series is its own line and every
 * median keeps its count. A period with no done run
 * has no point, never zero. A Fixed marker after the last done run still
 * extends the graph to its period.
 */
export function panelPeriods(
  points: readonly Point[],
  scenarioId: string,
  agentModelId: string,
  interval: SimulationEfficiencyQuery['interval'],
  markers: readonly Marker[],
): Panel {
  const mine = points
    .filter(
      (one) =>
        one.scenarioId === scenarioId && one.agentModelId === agentModelId,
    )
    .toSorted(
      (a, b) =>
        a.period.localeCompare(b.period) ||
        a.lastEndedAt.localeCompare(b.lastEndedAt),
    );
  const series: PanelSeries[] = [];
  const byPeriod = new Map<string, Record<string, Point>>();
  for (const point of mine) {
    const key = seriesKeyOf(point);
    if (!series.some((one) => one.key === key))
      series.push({ key, first: point });
    const period = new Date(point.period).toISOString();
    byPeriod.set(period, { ...byPeriod.get(period), [key]: point });
  }
  const fixedIn = new Map<string, string[]>();
  for (const marker of markers.filter(
    (one) => one.scenarioId === scenarioId && one.agentModelId === agentModelId,
  )) {
    const period = periodOf(new Date(marker.fixedAt), interval).toISOString();
    fixedIn.set(period, [
      ...(fixedIn.get(period) ?? []),
      marker.recommendationId,
    ]);
  }
  const all = [...byPeriod.keys(), ...fixedIn.keys()].toSorted();
  const first = all.at(0);
  const last = all.at(-1);
  if (first === undefined || last === undefined)
    return { series: [], periods: [] };
  const periods: PanelPeriod[] = [];
  for (
    let at = new Date(first);
    at.getTime() <= new Date(last).getTime();
    at = nextPeriod(at, interval)
  ) {
    const period = at.toISOString();
    periods.push({
      period,
      points: byPeriod.get(period) ?? {},
      fixed: fixedIn.get(period) ?? [],
    });
  }
  return { series, periods };
}

/**
 * What each series' point in a period says beside it, by series key: how
 * many done runs its median is over (never a median without its
 * count), and what changed there: a new series starting (with the model it
 * runs), a new harness version within a series, a recommendation that
 * became Fixed.
 */
export function periodNotes(
  panel: Panel,
  index: number,
  headlineOf: (recommendationId: string) => string | undefined,
): Record<string, string> {
  const period = panel.periods[index];
  if (period === undefined) return {};
  const notes: Record<string, string> = {};
  for (const [key, point] of Object.entries(period.points)) {
    const earlier = panel.periods
      .slice(0, index)
      .findLast((one) => one.points[key] !== undefined)?.points[key];
    const startsHere = earlier === undefined && panel.series[0]?.key !== key;
    // A new series is compared with the latest point before it, of any
    // series, so a harness change that came with it still shows.
    const before =
      earlier ??
      panel.periods
        .slice(0, index)
        .flatMap((one) => Object.values(one.points))
        .toSorted((a, b) => a.lastEndedAt.localeCompare(b.lastEndedAt))
        .at(-1);
    const harness = point.harnessVersions.join(', ');
    notes[key] = [
      copy.cellDetail(point.doneRuns),
      startsHere ? copy.newSeries(point.modelServed) : null,
      before !== undefined &&
      harness !== '' &&
      harness !== before.harnessVersions.join(', ')
        ? copy.harnessFrom(harness)
        : null,
      ...period.fixed.map((id) => copy.fixedHere(headlineOf(id))),
    ]
      .filter((one) => one !== null)
      .join(' · ');
  }
  return notes;
}
