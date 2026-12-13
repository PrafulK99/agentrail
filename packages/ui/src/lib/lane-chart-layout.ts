// A badge is 17px. Visits closer than this land on the same pixels.
export const BADGE_CLEAR = 18;

// A burst's label is about this wide. Runs closer than this cover each other.
export const LABEL_CLEAR = 80;

/** A burst was drawn from a run that had no visits. */
class LaneChartBurstError extends Error {
  override readonly name = 'LaneChartBurstError';
}

export type BurstPoint = {
  id: string;
  laneId: string;
  badge: string;
  /** Badge anchor, in pixels along the time axis. */
  x: number;
  start: number;
  end: number;
  flagged: boolean;
  returning: boolean;
};

export type LaneBurst = {
  id: string;
  segmentIds: readonly string[];
  hops: number;
  /** Each member's start, in order, so a window can be fitted to them. */
  starts: readonly number[];
  /** The first and last badge in the run, already formatted. */
  from: string;
  to: string;
  start: number;
  end: number;
  x0: number;
  x1: number;
  lanes: readonly {
    laneId: string;
    label: string;
    /** Where that lane's pill sits, in pixels along the time axis. */
    x: number;
    flagged: boolean;
    returning: boolean;
  }[];
};

/**
 * Consecutive visits whose badges would touch become one run. Runs whose
 * labels would cover each other become one run too, and a visit between them
 * joins it. A visit that clears the badge beside it, with no run on both
 * sides, stays on its own.
 */
export function burstsOf(points: readonly BurstPoint[]): LaneBurst[] {
  return joinNear(tightRuns(points), points).map(burstOf);
}

function tightRuns(points: readonly BurstPoint[]): BurstPoint[][] {
  const runs: BurstPoint[][] = [];
  let run: BurstPoint[] = [];
  for (const point of points) {
    const previous = run.at(-1);
    if (
      previous !== undefined &&
      Math.abs(point.x - previous.x) < BADGE_CLEAR
    ) {
      run.push(point);
      continue;
    }
    if (run.length > 1) runs.push(run);
    run = [point];
  }
  if (run.length > 1) runs.push(run);
  return runs;
}

// The gap is the space between the two runs' badge extents. A visit recorded
// later can still land further left, and the joined span has to keep it.
function joinNear(
  runs: readonly (readonly BurstPoint[])[],
  points: readonly BurstPoint[],
): BurstPoint[][] {
  const joined: BurstPoint[][] = [];
  for (const run of runs) {
    const previous = joined.at(-1);
    const prev = previous === undefined ? undefined : extent(previous);
    const next = extent(run);
    if (
      previous === undefined ||
      prev === undefined ||
      next.lo - prev.hi >= LABEL_CLEAR
    ) {
      joined.push([...run]);
      continue;
    }
    const from = Math.min(prev.lo, next.lo);
    const to = Math.max(prev.hi, next.hi);
    joined[joined.length - 1] = points.filter(
      (point) => point.x >= from && point.x <= to,
    );
  }
  return joined;
}

function extent(points: readonly BurstPoint[]) {
  let lo = Infinity;
  let hi = -Infinity;
  for (const point of points) {
    lo = Math.min(lo, point.x);
    hi = Math.max(hi, point.x);
  }
  return { lo, hi };
}

/**
 * A window in which a typical pair of `starts` is at least a badge apart on
 * `track`. One pair at the same instant does not shrink the window to that
 * instant; that pair stays a run. A run that already fits is returned whole.
 */
export function readableSpan(
  starts: readonly number[],
  track: number,
  domain: { start: number; end: number },
): { start: number; end: number } {
  const ordered = [...starts].toSorted((left, right) => left - right);
  const first = ordered[0];
  const last = ordered.at(-1);
  if (first === undefined || last === undefined)
    return { start: domain.start, end: domain.end };
  const gaps: number[] = [];
  for (let index = 1; index < ordered.length; index += 1) {
    const earlier = ordered[index - 1];
    const later = ordered[index];
    if (earlier === undefined || later === undefined) continue;
    const gap = later - earlier;
    if (gap > 0) gaps.push(gap);
  }
  const domainSpan = Math.max(domain.end - domain.start, 1);
  const typical = gaps.toSorted((left, right) => left - right)[
    Math.floor((gaps.length - 1) / 2)
  ];
  if (typical === undefined) {
    const pad = domainSpan * 0.02;
    return clampSpan(first - pad, last + pad, domain);
  }
  // A little past a badge, so the pair still clears once the ends are inset.
  const duration = (typical * Math.max(track, 1)) / (BADGE_CLEAR + 8);
  if (last - first <= duration) return clampSpan(first, last, domain);
  return clampSpan(first, first + duration, domain);
}

function burstOf(run: readonly BurstPoint[]): LaneBurst {
  const first = run[0];
  const last = run.at(-1);
  if (first === undefined || last === undefined)
    throw new LaneChartBurstError(
      'Drawing a burst failed: the run had no visits',
    );
  const byLane = new Map<string, BurstPoint[]>();
  let x0 = first.x;
  let x1 = first.x;
  for (const point of run) {
    const stays = byLane.get(point.laneId);
    if (stays === undefined) byLane.set(point.laneId, [point]);
    else stays.push(point);
    x0 = Math.min(x0, point.x);
    x1 = Math.max(x1, point.x);
  }
  return {
    id: `${first.id}:${last.id}`,
    segmentIds: run.map((point) => point.id),
    hops: run.length,
    starts: run.map((point) => point.start),
    from: first.badge,
    to: last.badge,
    start: run.reduce((min, point) => Math.min(min, point.start), first.start),
    end: run.reduce((max, point) => Math.max(max, point.end), first.end),
    x0,
    x1,
    lanes: [...byLane.entries()].map(([laneId, stays]) =>
      laneOf(laneId, stays),
    ),
  };
}

function laneOf(laneId: string, stays: readonly BurstPoint[]) {
  const opening = stays[0];
  const closing = stays.at(-1);
  if (opening === undefined || closing === undefined)
    throw new LaneChartBurstError(
      `Drawing a burst failed: ${laneId} was grouped with no visits`,
    );
  return {
    laneId,
    label:
      opening.badge === closing.badge
        ? opening.badge
        : `${opening.badge}\u2013${closing.badge}`,
    x: (opening.x + closing.x) / 2,
    flagged: stays.some((stay) => stay.flagged),
    returning: stays.every((stay) => stay.returning),
  };
}

function clampSpan(
  start: number,
  end: number,
  domain: { start: number; end: number },
) {
  const lo = Math.max(domain.start, Math.min(start, domain.end));
  const hi = Math.min(domain.end, Math.max(end, lo));
  return { start: lo, end: hi === lo ? Math.min(domain.end, lo + 1) : hi };
}
