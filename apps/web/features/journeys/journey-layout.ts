import type { JourneySurface, JourneyVisualLink } from '@agentrail/contracts';
import type { ObservedJourneyView, ObservedStep } from './journey-view';

const GAP_THRESHOLD_MS = 30_000;
const COMPRESSED_GAP_MS = 8_000;
const MAX_GAP_MARKS = 40;
const BUCKETS_PER_LANE = 10;
export const GRAPH_WIDTH = 1120;
export const LANE_HEIGHT = 76;
export const TRACK_LEFT = 120;
export const TRACK_RIGHT = 48;

type Gap = { start: number; end: number };
export type JourneyNode = {
  id: string;
  x: number;
  y: number;
  surface: JourneySurface;
  events: ObservedStep[];
};
export type JourneyConnection = {
  link: JourneyVisualLink;
  from: JourneyNode;
  to: JourneyNode;
  arrow: boolean;
};

// Long requests cover the time until their end, even across later starts.
export function observedGaps(steps: readonly ObservedStep[]): Gap[] {
  const sorted = [...steps].sort((a, b) => a.start - b.start);
  const gaps: Gap[] = [];
  let end: number | undefined;
  for (const event of sorted) {
    if (end !== undefined && event.start > end)
      gaps.push({ start: end, end: event.start });
    end = Math.max(end ?? event.end, event.end);
  }
  return gaps;
}

function timeScale(start: number, gaps: readonly Gap[]) {
  let removed = 0;
  const offsets = gaps.map((gap) => {
    const before = removed;
    removed += gap.end - gap.start - COMPRESSED_GAP_MS;
    return { ...gap, before };
  });
  return (at: number) => {
    let low = 0,
      high = offsets.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      const candidate = offsets[middle];
      if (candidate === undefined)
        throw new RangeError('A gap offset is missing.');
      if (candidate.start < at) low = middle + 1;
      else high = middle;
    }
    const gap = offsets[low - 1];
    if (gap === undefined) return at - start;
    const length = gap.end - gap.start;
    return (
      at -
      start -
      gap.before -
      Math.min(at - gap.start, length) * (1 - COMPRESSED_GAP_MS / length)
    );
  };
}

export function layoutJourney(
  view: ObservedJourneyView,
  compressed: boolean,
  selectedId?: string,
  width = GRAPH_WIDTH,
) {
  const bucketsPerLane = Math.min(
    BUCKETS_PER_LANE,
    Math.max(1, Math.floor((width - TRACK_LEFT - TRACK_RIGHT) / 96)),
  );
  const gaps = observedGaps(view.steps).filter(
    (gap) => gap.end - gap.start > GAP_THRESHOLD_MS,
  );
  const scaled = timeScale(view.start, compressed ? gaps : []);
  const span = scaled(view.end);
  const x = (at: number) =>
    TRACK_LEFT +
    (span === 0 ? 0.5 : scaled(at) / span) * (width - TRACK_LEFT - TRACK_RIGHT);
  const buckets = new Map<string, JourneyNode>();
  const nodeByEvent = new Map<string, JourneyNode>();
  for (const event of view.steps) {
    const bucket = Math.min(
      bucketsPerLane - 1,
      Math.max(
        0,
        Math.floor(
          ((x(event.start) - TRACK_LEFT) / (width - TRACK_LEFT - TRACK_RIGHT)) *
            bucketsPerLane,
        ),
      ),
    );
    const key = `${event.step.surface}:${bucket}`;
    let node = buckets.get(key);
    if (!node) {
      node = {
        id: key,
        x:
          TRACK_LEFT +
          ((bucket + 0.5) * (width - TRACK_LEFT - TRACK_RIGHT)) /
            bucketsPerLane,
        y: 52 + view.lanes.indexOf(event.step.surface) * LANE_HEIGHT,
        surface: event.step.surface,
        events: [],
      };
      buckets.set(key, node);
    }
    node.events.push(event);
    nodeByEvent.set(event.step.eventId, node);
  }
  const nodes = [...buckets.values()];
  // Show exact geometry for single events and the selected event inside a
  // group. This stays bounded by the visible groups without merging separate
  // durations into an invented continuous observation.
  const observations = nodes.flatMap((node) => {
    const event =
      node.events.length === 1
        ? node.events[0]
        : node.events.find((item) => item.step.eventId === selectedId);
    return event === undefined
      ? []
      : [
          {
            eventId: event.step.eventId,
            start: event.start,
            end: event.end,
            startX: x(event.start),
            endX: x(event.end),
            y: node.y + 24,
            kind:
              event.end > event.start
                ? ('interval' as const)
                : ('point' as const),
          },
        ];
  });
  const prioritized = [...view.inspection.visualization.links].sort(
    (a, b) =>
      Number(b.from === selectedId || b.to === selectedId) -
      Number(a.from === selectedId || a.to === selectedId),
  );
  const connections: JourneyConnection[] = [];
  const drawn = new Set<string>();
  for (const link of prioritized) {
    const from = nodeByEvent.get(link.from),
      to = nodeByEvent.get(link.to);
    if (!from || !to || from === to) continue;
    const key = `${from.id}:${to.id}:${link.rule}:${link.status}:${String(link.causal)}`;
    if (drawn.has(key)) continue;
    drawn.add(key);
    if (connections.length < 200)
      connections.push({
        link,
        from,
        to,
        arrow: link.causal && link.status !== 'downgraded',
      });
  }
  const markedGaps = [...gaps]
    .sort((a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start)
    .slice(0, MAX_GAP_MARKS)
    .sort((a, b) => a.start - b.start);
  return {
    width,
    nodes,
    observations,
    connections,
    limited: drawn.size > 200,
    gapCount: gaps.length,
    gaps: markedGaps.map((gap) => ({
      ...gap,
      x: x(gap.start),
      width: x(gap.end) - x(gap.start),
    })),
    ticks: [view.start, (view.start + view.end) / 2, view.end].map((at) => ({
      at,
      x: x(at),
    })),
    locate: x,
    height: 76 + view.lanes.length * LANE_HEIGHT,
  };
}

// A lane block covers every event grouped into it, not the first instant.
export function blockSpan(events: readonly { start: number; end: number }[]) {
  const first = events[0];
  if (!first) return { start: 0, end: 0 };
  let start = first.start;
  let end = first.end;
  for (const event of events) {
    if (event.start < start) start = event.start;
    if (event.end > end) end = event.end;
  }
  return { start, end };
}
