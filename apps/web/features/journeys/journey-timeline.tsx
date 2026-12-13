'use client';

import { useMemo, type ReactNode } from 'react';
import { Bot, ChartColumn, File } from 'lucide-react';
import type { JourneySurface } from '@agentrail/contracts';
import { journeysCopy } from './copy';
import { inspectionCopy as copy } from './inspection-copy';
import { durationLabel, elapsed } from './format';
import {
  stepFailed,
  type ObservedJourneyView,
  type ObservedStep,
} from './journey-view';
import { actorName } from './present';
import { SurfaceGlyph } from './parts';
import {
  TraceWaterfall,
  type TraceSpan,
  type TraceSpanStatus,
} from './trace-waterfall';

export function JourneyTimeline({
  view,
  selectedId,
  matchingIds,
  playhead,
  footer,
  onExplore,
}: {
  view: ObservedJourneyView;
  selectedId: string | null;
  matchingIds: ReadonlySet<string>;
  /** Milliseconds into the journey the replay has reached, while it replays. */
  playhead: number | null;
  footer?: ReactNode;
  onSelect: (id: string) => void;
  onExplore: (ids: string[]) => void;
}) {
  const trace = useMemo(
    () => journeyTrace(view, matchingIds),
    [view, matchingIds],
  );
  const openId = selectedId === null ? null : spanOf(trace, selectedId);
  return (
    <TraceWaterfall
      appearance="journey"
      title={copy.traceTitle}
      axisLabel="Step"
      markSlowest={false}
      details={false}
      minRange={1}
      root={trace.root}
      {...(playhead !== null ? { now: playhead } : {})}
      openId={openId}
      onOpenChange={(id) => {
        if (id === null) return;
        const events = trace.events.get(id);
        if (events && events.length > 0) onExplore(events);
      }}
      mark={<ChartColumn aria-hidden="true" className="size-3.5" />}
      stats={[]}
      footer={footer}
    />
  );
}

function spanOf(
  trace: ReturnType<typeof journeyTrace>,
  eventId: string,
): string | null {
  for (const [id, events] of trace.events) {
    if (events.includes(eventId)) return id;
  }
  return null;
}

export function journeyTrace(
  view: ObservedJourneyView,
  matchingIds: ReadonlySet<string>,
) {
  const origin = view.start;
  const actor = view.inspection.journey.actor;
  const name = actorName(actor);
  const host = dominantHost(view.steps);
  const events = new Map<string, string[]>();
  const children = view.lanes.map((surface) =>
    surfaceSpan(view, surface, origin, matchingIds, events),
  );
  const rootEvents = view.steps.map((event) => event.step.eventId);
  events.set('journey', rootEvents);
  const root: TraceSpan = {
    id: 'journey',
    name,
    kind: 'agent',
    status: statusOf(view.steps),
    start: 0,
    end: Math.max(0, view.end - origin),
    detail: [actor.basis ? journeysCopy.basis(actor.basis) : '', host]
      .filter((part) => part !== '')
      .join(' · '),
    input: host === '' ? name : `${name} on ${host}`,
    icon: <Bot aria-hidden="true" className="size-3.5" />,
    dimmed: rootEvents.every((id) => !matchingIds.has(id)),
    children,
  };
  return { root, events };
}

function surfaceSpan(
  view: ObservedJourneyView,
  surface: JourneySurface,
  origin: number,
  matchingIds: ReadonlySet<string>,
  events: Map<string, string[]>,
): TraceSpan {
  const steps = view.steps.filter((event) => event.step.surface === surface);
  const groups = new Map<string, ObservedStep[]>();
  for (const event of steps) {
    const existing = groups.get(event.label);
    if (existing) existing.push(event);
    else groups.set(event.label, [event]);
  }
  const children = [...groups.entries()].map(([label, grouped]) =>
    requestSpan(view, surface, label, grouped, origin, matchingIds, events),
  );
  const ids = steps.map((event) => event.step.eventId);
  const id = `surface:${surface}`;
  events.set(id, ids);
  const host = dominantHost(steps);
  const { start, end } = bounds(steps, origin);
  return {
    id,
    name: journeysCopy.surfaceLabel(surface),
    kind: 'subagent',
    status: statusOf(steps),
    start,
    end,
    detail: `${host === '' ? journeysCopy.surfaceLabel(surface) : host} · ${countLabel(steps.length, 'event')}`,
    icon: <SurfaceGlyph surface={surface} />,
    dimmed: ids.every((eventId) => !matchingIds.has(eventId)),
    children,
  };
}

function requestSpan(
  view: ObservedJourneyView,
  surface: JourneySurface,
  label: string,
  grouped: ObservedStep[],
  origin: number,
  matchingIds: ReadonlySet<string>,
  events: Map<string, string[]>,
): TraceSpan {
  const ids = grouped.map((event) => event.step.eventId);
  const id = `request:${surface}:${label}`;
  events.set(id, ids);
  const { start, end } = bounds(grouped, origin);
  const first = grouped[0];
  const offset = first === undefined ? 0 : first.start - view.start;
  const offsetLabel =
    offset < 1000
      ? durationLabel(offset)
      : elapsed(new Date(view.start).toISOString(), first?.step.at ?? '');
  const ambiguity = ambiguityNote(grouped);
  return {
    id,
    name: ambiguity === null ? label : `${label} · ${ambiguity}`,
    kind: 'tool',
    status: statusOf(grouped),
    start,
    end,
    detail:
      first === undefined
        ? ''
        : `${countLabel(grouped.length, 'request')} · +${offsetLabel}`,
    icon: <File aria-hidden="true" className="size-3.5" />,
    dimmed: ids.every((eventId) => !matchingIds.has(eventId)),
  };
}

function ambiguityNote(grouped: readonly ObservedStep[]) {
  const count = grouped.filter(
    (event) => event.step.context.placement === 'ambiguous',
  ).length;
  if (count === 0) return null;
  // One event says what it is. A group says how many of its events are.
  if (grouped.length === 1) return copy.placement('ambiguous');
  return journeysCopy.ambiguousCount(count);
}

function bounds(steps: readonly ObservedStep[], origin: number) {
  const first = steps[0];
  if (!first) return { start: 0, end: 0 };
  let start = first.start;
  let end = first.end;
  for (const event of steps) {
    if (event.start < start) start = event.start;
    if (event.end > end) end = event.end;
  }
  return { start: Math.max(0, start - origin), end: Math.max(0, end - origin) };
}

function statusOf(steps: readonly ObservedStep[]): TraceSpanStatus {
  return steps.some((event) => stepFailed(event.step)) ? 'failed' : 'done';
}

// The host most of these steps were sent to, or '' where none was recorded.
export function dominantHost(steps: readonly ObservedStep[]) {
  const counts = new Map<string, number>();
  for (const event of steps) {
    const host = event.step.http?.host;
    if (!host) continue;
    counts.set(host, (counts.get(host) ?? 0) + 1);
  }
  let host = '';
  let seen = 0;
  for (const [name, count] of counts) {
    if (count > seen) {
      host = name;
      seen = count;
    }
  }
  return host;
}

function countLabel(count: number, noun: 'event' | 'request') {
  const word = count === 1 ? noun : `${noun}s`;
  return `${count.toLocaleString()} ${word}`;
}
