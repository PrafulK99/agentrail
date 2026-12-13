'use client';

import { ArrowLeft } from 'lucide-react';
import {
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';

import {
  burstsOf,
  readableSpan,
  type LaneBurst,
} from '../lib/lane-chart-layout';
import { Button } from './button';
import { cn } from '../lib/utils';

export type LaneChartLane = {
  id: string;
  label: string;
  sublabel?: string | undefined;
  icon?: ReactNode;
  // Flagged marks on the lane, drawn as a count beside its label.
  flags?: number | undefined;
  // The lane's name for a screen reader, since the count is a number only.
  name: string;
};

export type LaneChartMark = { at: number; flagged: boolean };

export type LaneChartSegment = {
  id: string;
  laneId: string;
  start: number;
  end: number;
  // What the segment's badge reads, as its number in the order.
  badge: string;
  // A word beside the badge.
  note?: string | undefined;
  // A segment on a lane that had one before: its badge and the connector
  // into it are dashed.
  returning?: boolean | undefined;
  flagged?: boolean | undefined;
  marks: readonly LaneChartMark[];
  name: string;
};

export type LaneChartTick = { at: number; label: string };

export type LaneChartWindow = { start: number; end: number };

const LABEL_WIDTH = 196;
const PAD_START = 18;
const PAD_END = 30;
const AXIS = 30;
const LANE = 48;
// Tall enough for the reset button, which sits in the lane-label column.
const OVERVIEW = 40;
const BADGE_OFFSET = 17;
const FADED = 0.25;
// Room a note takes beside its badge; nearer the end it goes before it.
const NOTE_ROOM = 72;

/** A segment that names a lane the chart was not given. */
class LaneChartLaneError extends Error {
  override readonly name = 'LaneChartLaneError';
}

/**
 * Lanes on one time axis: each lane a place, each segment a stay there, in
 * the order they happened, joined by a connector from one to the next. Visits
 * whose badges would land on each other collapse into one run: the bars and
 * flagged marks stay, and the run is one control. `view`, when given, is the
 * stretch the axis shows; the whole span stays in the strip above it. A
 * playhead, when given, reveals what came before it. `emphasised`, when
 * given, fades every segment outside it; hovering a lane fades the others.
 */
export function LaneChart({
  label,
  lanes,
  segments,
  end,
  ticks,
  playhead,
  view = null,
  onViewChange,
  formatHops,
  burstName,
  onSelectBurst,
  selectedBurstId = null,
  resetLabel,
  selectedLaneId = null,
  selectedSegmentId = null,
  activeSegmentId = null,
  emphasised = null,
  onSelectLane,
  onSelectSegment,
  className,
}: {
  label: string;
  lanes: readonly LaneChartLane[];
  // In the order they happened.
  segments: readonly LaneChartSegment[];
  end: number;
  ticks: readonly LaneChartTick[];
  playhead?: number | undefined;
  // The stretch the axis shows. Null is the whole span, from 0 to `end`.
  view?: LaneChartWindow | null;
  onViewChange?: (view: LaneChartWindow | null) => void;
  formatHops: (count: number) => string;
  burstName: (range: string, hops: number) => string;
  onSelectBurst: (burst: { id: string; segmentIds: readonly string[] }) => void;
  selectedBurstId?: string | null;
  resetLabel: string;
  selectedLaneId?: string | null;
  selectedSegmentId?: string | null;
  // Where the playhead is: its lane is marked.
  activeSegmentId?: string | null;
  emphasised?: ReadonlySet<string> | null;
  onSelectLane: (id: string) => void;
  onSelectSegment: (id: string) => void;
  className?: string | undefined;
}) {
  const clipId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const controls = useRef(new Map<string, HTMLButtonElement>());
  const brushRef = useRef<{ origin: number; current: number } | null>(null);
  const [width, setWidth] = useState(0);
  const [hovered, setHovered] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const [brush, setBrush] = useState<{
    origin: number;
    current: number;
  } | null>(null);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (root === null) return;
    setWidth(root.clientWidth);
    const observer = new ResizeObserver(([entry]) => {
      if (entry !== undefined) setWidth(entry.contentRect.width);
    });
    observer.observe(root);
    return () => observer.disconnect();
  }, []);

  const plotTop = view === null ? 0 : OVERVIEW;
  const height = plotTop + AXIS + lanes.length * LANE + 6;
  const geometry = useMemo(() => {
    const track = Math.max(0, width - LABEL_WIDTH - PAD_START - PAD_END);
    const viewStart = view?.start ?? 0;
    const viewEnd = view?.end ?? end;
    const span = viewEnd > viewStart ? viewEnd - viewStart : 1;
    const full = end > 0 ? end : 1;
    const x = (at: number) =>
      LABEL_WIDTH +
      PAD_START +
      ((Math.min(Math.max(at, viewStart), viewEnd) - viewStart) / span) * track;
    const fullX = (at: number) =>
      LABEL_WIDTH +
      PAD_START +
      (Math.min(Math.max(at, 0), full) / full) * track;
    const timeAt = (px: number) => {
      const share = (px - LABEL_WIDTH - PAD_START) / Math.max(track, 1);
      return viewStart + Math.min(1, Math.max(0, share)) * span;
    };
    const rows = new Map(lanes.map((lane, index) => [lane.id, index]));
    const rowOf = (laneId: string) => {
      const row = rows.get(laneId);
      if (row === undefined)
        throw new LaneChartLaneError(
          `Drawing the lane chart failed: a segment names lane ${laneId}, which is not among its lanes`,
        );
      return row;
    };
    const y = (laneId: string) =>
      plotTop + AXIS + rowOf(laneId) * LANE + LANE / 2;
    const placed = segments.map((segment, index) => {
      const previous = segments[index - 1];
      const start = x(segment.start);
      const finish = Math.max(x(segment.end), start + 4);
      const centre = y(segment.laneId);
      // Coming down from a lane above, the badge sits below the bar, clear
      // of the connector that arrives from above.
      const below =
        previous !== undefined &&
        rowOf(previous.laneId) < rowOf(segment.laneId);
      const badgeX = start + (below ? 4 : 0);
      return {
        segment,
        start,
        finish,
        y: centre,
        badgeX,
        badgeY: centre + (below ? BADGE_OFFSET : -BADGE_OFFSET),
        noteBefore: badgeX + NOTE_ROOM > width,
      };
    });
    const revealed = placed.filter(
      (place) => playhead === undefined || place.segment.start <= playhead,
    );
    const shown = revealed.filter(
      (place) =>
        place.segment.end >= viewStart && place.segment.start <= viewEnd,
    );
    const bursts = burstsOf(
      shown
        .filter(
          (place) =>
            place.segment.start >= viewStart && place.segment.start <= viewEnd,
        )
        .map((place) => ({
          id: place.segment.id,
          laneId: place.segment.laneId,
          badge: place.segment.badge,
          x: place.badgeX,
          start: place.segment.start,
          end: place.segment.end,
          flagged: place.segment.flagged === true,
          returning: place.segment.returning === true,
        })),
    );
    const burstBySegment = new Map<string, LaneBurst>();
    for (const burst of bursts)
      for (const id of burst.segmentIds) burstBySegment.set(id, burst);
    // Into every segment but the first, from the one before it. A run draws
    // one bracket instead of a connector per hop.
    const connectors = placed.flatMap((to, index) => {
      const from = placed[index - 1];
      if (from === undefined) return [];
      const fromBurst = burstBySegment.get(from.segment.id);
      const toBurst = burstBySegment.get(to.segment.id);
      if (fromBurst !== undefined && fromBurst === toBurst) return [];
      const middle = (from.finish + to.start) / 2;
      const down = to.y > from.y ? 1 : -1;
      const round = Math.min(
        6,
        Math.abs(to.y - from.y) / 2,
        Math.max(0.5, (to.start - from.finish) / 2),
      );
      return [
        {
          id: to.segment.id,
          from: from.segment.laneId,
          to: to.segment.laneId,
          returning: to.segment.returning === true,
          d: [
            `M${num(from.finish)} ${num(from.y)}`,
            `H${num(middle - round)}`,
            `Q${num(middle)} ${num(from.y)} ${num(middle)} ${num(from.y + down * round)}`,
            `V${num(to.y - down * round)}`,
            `Q${num(middle)} ${num(to.y)} ${num(middle + round)} ${num(to.y)}`,
            `H${num(to.start)}`,
          ].join(' '),
        },
      ];
    });
    return {
      x,
      fullX,
      timeAt,
      y,
      track,
      placed,
      shown,
      connectors,
      bursts,
      burstBySegment,
      measured: track > 0,
      viewEnd,
    };
  }, [width, end, view, playhead, lanes, segments, plotTop]);

  const lit = (id: string) => emphasised === null || emphasised.has(id);
  const faded = (segment: LaneChartSegment) =>
    !lit(segment.id) || (hovered !== null && segment.laneId !== hovered);
  const litLanes = new Set(
    segments
      .filter((segment) => lit(segment.id))
      .map((segment) => segment.laneId),
  );
  const activeLane =
    activeSegmentId === null
      ? null
      : (segments.find((segment) => segment.id === activeSegmentId)?.laneId ??
        null);
  const revealedTo = playhead === undefined ? null : geometry.x(playhead);
  const focusables: { id: string }[] = [];
  const seenBursts = new Set<string>();
  for (const place of geometry.shown) {
    if (view !== null && place.segment.start < view.start) continue;
    const burst = geometry.burstBySegment.get(place.segment.id);
    if (burst !== undefined) {
      if (seenBursts.has(burst.id)) continue;
      seenBursts.add(burst.id);
      focusables.push({ id: burst.id });
      continue;
    }
    focusables.push({ id: place.segment.id });
  }
  const tabStop =
    focusables.find((item) => item.id === focused)?.id ??
    focusables.find((item) => item.id === selectedSegmentId)?.id ??
    focusables.find((item) => item.id === selectedBurstId)?.id ??
    focusables[0]?.id;

  function hover(event: ReactPointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    const local = event.clientY - box.top - plotTop - AXIS;
    if (local < 0) {
      setHovered(null);
      return;
    }
    const index = Math.floor(local / LANE);
    setHovered(lanes[index]?.id ?? null);
  }
  function move(event: KeyboardEvent<HTMLButtonElement>, id: string) {
    const index = focusables.findIndex((item) => item.id === id);
    const next =
      event.key === 'ArrowRight' || event.key === 'ArrowDown'
        ? index + 1
        : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
          ? index - 1
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? focusables.length - 1
              : null;
    if (next === null) return;
    event.preventDefault();
    const target =
      focusables[Math.max(0, Math.min(focusables.length - 1, next))];
    if (target === undefined) return;
    setFocused(target.id);
    controls.current.get(target.id)?.focus();
  }
  function remember(id: string, node: HTMLButtonElement | null) {
    if (node === null) {
      controls.current.delete(id);
      return;
    }
    controls.current.set(id, node);
  }

  const route = (
    <>
      {geometry.connectors.map((connector) => (
        <path
          key={connector.id}
          d={connector.d}
          fill="none"
          strokeWidth={2}
          strokeDasharray={connector.returning ? '4 3' : undefined}
          className="stroke-[var(--chart-1-hover)]"
          opacity={
            !lit(connector.id) ||
            (hovered !== null &&
              connector.from !== hovered &&
              connector.to !== hovered)
              ? FADED
              : 1
          }
        />
      ))}
      {geometry.placed.map((place) => (
        <line
          key={place.segment.id}
          x1={num(place.start)}
          x2={num(place.finish)}
          y1={num(place.y)}
          y2={num(place.y)}
          strokeWidth={7}
          strokeLinecap="round"
          className="stroke-[var(--chart-1-hover)]"
          opacity={faded(place.segment) ? FADED : 1}
        />
      ))}
    </>
  );

  const brushLeft = brush === null ? 0 : Math.min(brush.origin, brush.current);
  const brushWidth =
    brush === null ? 0 : Math.abs(brush.current - brush.origin);

  return (
    <div
      ref={rootRef}
      role="group"
      aria-label={label}
      data-slot="lane-chart"
      className={cn('relative min-w-0 overflow-hidden select-none', className)}
      style={{ height }}
      onPointerMove={hover}
      onPointerLeave={() => setHovered(null)}
    >
      {view === null ? null : (
        <Overview
          width={width}
          end={end}
          view={view}
          segments={segments}
          resetLabel={resetLabel}
          fullX={geometry.fullX}
          track={geometry.track}
          onViewChange={onViewChange}
        />
      )}
      <div
        aria-hidden="true"
        className="relative touch-none"
        style={{ height: AXIS }}
        onPointerDown={(event) => {
          if (event.button !== 0 || onViewChange === undefined) return;
          const root = rootRef.current;
          if (root === null) return;
          const x = event.clientX - root.getBoundingClientRect().left;
          if (x < LABEL_WIDTH) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          const next = { origin: x, current: x };
          brushRef.current = next;
          setBrush(next);
        }}
        onPointerMove={(event) => {
          const current = brushRef.current;
          if (current === null || rootRef.current === null) return;
          const x =
            event.clientX - rootRef.current.getBoundingClientRect().left;
          const next = { origin: current.origin, current: x };
          brushRef.current = next;
          setBrush(next);
        }}
        onPointerUp={() => {
          const current = brushRef.current;
          brushRef.current = null;
          setBrush(null);
          if (current === null || onViewChange === undefined) return;
          const left = Math.min(current.origin, current.current);
          const right = Math.max(current.origin, current.current);
          if (right - left < 8) return;
          const start = geometry.timeAt(left);
          const finish = geometry.timeAt(right);
          if (finish <= start) return;
          onViewChange({ start, end: finish });
        }}
      >
        {geometry.measured
          ? ticks.map((tick) => (
              <span
                key={tick.at}
                className={cn(
                  'absolute top-1.5 font-numeric text-[11px] leading-4 whitespace-nowrap text-[var(--color-text-tertiary)]',
                  tick.at >= geometry.viewEnd && geometry.viewEnd > 0
                    ? '-translate-x-full'
                    : '-translate-x-1/2',
                )}
                style={{ left: geometry.x(tick.at) }}
              >
                {tick.label}
              </span>
            ))
          : null}
      </div>
      {lanes.map((lane) => {
        const highlighted = hovered === lane.id || selectedLaneId === lane.id;
        const active = activeLane === lane.id;
        return (
          <div
            key={lane.id}
            data-state={
              active ? 'active' : highlighted ? 'highlighted' : undefined
            }
            className="flex border-b border-[var(--color-border-subtle)] data-[state=active]:bg-[var(--color-bg-selected)] data-[state=highlighted]:bg-[var(--color-bg-highlight)]"
            style={{ height: LANE }}
          >
            <button
              type="button"
              aria-label={lane.name}
              aria-pressed={selectedLaneId === lane.id}
              onClick={() => onSelectLane(lane.id)}
              className={cn(
                'relative z-10 flex h-full min-w-0 cursor-pointer items-center gap-2.5 rounded-[4px] pr-3 pl-3 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]',
                litLanes.has(lane.id) ? undefined : 'opacity-35',
              )}
              style={{ width: LABEL_WIDTH }}
            >
              <span className="flex size-[26px] shrink-0 items-center justify-center rounded-[4px] border border-[var(--color-border-default)] bg-[var(--color-bg-canvas)] text-[var(--color-text-secondary)] [&_svg]:size-3.5">
                {lane.icon}
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span
                  className={cn(
                    'truncate text-[13px] leading-5 text-[var(--color-text-primary)]',
                    active ? 'font-semibold' : 'font-medium',
                  )}
                  title={lane.label}
                >
                  {lane.label}
                </span>
                {lane.sublabel === undefined ? null : (
                  <span
                    className="truncate text-xs leading-4 text-[var(--color-text-tertiary)]"
                    title={lane.sublabel}
                  >
                    {lane.sublabel}
                  </span>
                )}
              </span>
              {lane.flags !== undefined && lane.flags > 0 ? (
                <span className="flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-[var(--color-bg-danger-solid)] px-1 font-numeric text-[10px] leading-none font-semibold text-[var(--color-bg-canvas)]">
                  {lane.flags.toLocaleString()}
                </span>
              ) : null}
            </button>
          </div>
        );
      })}
      {geometry.measured ? (
        <>
          <svg
            aria-hidden="true"
            width={width}
            height={height}
            className="pointer-events-none absolute inset-0"
          >
            <defs>
              <clipPath id={clipId}>
                <rect
                  x={0}
                  y={0}
                  width={num(revealedTo ?? width)}
                  height={height}
                />
              </clipPath>
            </defs>
            {ticks.map((tick) => (
              <line
                key={tick.at}
                x1={num(geometry.x(tick.at))}
                x2={num(geometry.x(tick.at))}
                y1={plotTop + AXIS - 6}
                y2={height}
                strokeWidth={1}
                className="stroke-[var(--color-border-subtle)]"
              />
            ))}
            {revealedTo === null ? null : <g opacity={0.16}>{route}</g>}
            <g clipPath={`url(#${clipId})`}>
              {route}
              {geometry.bursts.map((burst) => {
                const box = layoutBurst(
                  burst,
                  geometry.y,
                  prevClear(burst, geometry.placed, LABEL_WIDTH),
                  nextClear(burst, geometry.placed, width - 8),
                );
                const quiet = burstQuiet(burst, lit, hovered);
                return (
                  <rect
                    key={burst.id}
                    x={num(box.bracket.left)}
                    y={num(box.bracket.top)}
                    width={num(box.bracket.width)}
                    height={num(box.bracket.height)}
                    rx={8}
                    fill="none"
                    strokeWidth={selectedBurstId === burst.id ? 1.5 : 1}
                    className={
                      selectedBurstId === burst.id
                        ? 'stroke-[var(--color-bg-accent)]'
                        : 'stroke-[var(--color-border-strong)]'
                    }
                    opacity={quiet ? FADED : 1}
                  />
                );
              })}
              {geometry.placed.map((place) =>
                place.segment.marks.map((mark, index) =>
                  mark.flagged ? (
                    <circle
                      key={`${place.segment.id}:${String(index)}`}
                      cx={num(geometry.x(mark.at))}
                      cy={num(place.y)}
                      r={4.6}
                      strokeWidth={1.5}
                      className="fill-[var(--color-bg-danger-solid)] stroke-[var(--color-bg-canvas)]"
                      opacity={faded(place.segment) ? FADED : 1}
                    />
                  ) : (
                    <circle
                      key={`${place.segment.id}:${String(index)}`}
                      cx={num(geometry.x(mark.at))}
                      cy={num(place.y)}
                      r={1.8}
                      className="fill-[var(--color-bg-canvas)]"
                      opacity={faded(place.segment) ? FADED : 1}
                    />
                  ),
                ),
              )}
            </g>
            {revealedTo === null ? null : (
              <line
                x1={num(revealedTo)}
                x2={num(revealedTo)}
                y1={plotTop + AXIS - 4}
                y2={height}
                strokeWidth={1}
                className="stroke-[var(--color-text-primary)]"
              />
            )}
          </svg>
          {brushWidth > 0 ? (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute bg-[var(--color-bg-selected)] opacity-70"
              style={{
                left: brushLeft,
                width: brushWidth,
                top: plotTop,
                height: height - plotTop,
              }}
            />
          ) : null}
          {geometry.bursts.map((burst) => {
            const box = layoutBurst(
              burst,
              geometry.y,
              prevClear(burst, geometry.placed, LABEL_WIDTH),
              nextClear(burst, geometry.placed, width - 8),
            );
            const range =
              burst.from === burst.to
                ? burst.from
                : `${burst.from}\u2013${burst.to}`;
            return (
              <button
                key={burst.id}
                ref={(node) => remember(burst.id, node)}
                type="button"
                aria-label={burstName(range, burst.hops)}
                aria-pressed={selectedBurstId === burst.id}
                tabIndex={burst.id === tabStop ? 0 : -1}
                onClick={() => {
                  if (selectedBurstId === burst.id) {
                    onViewChange?.(
                      readableSpan(burst.starts, geometry.track, {
                        start: 0,
                        end,
                      }),
                    );
                    return;
                  }
                  onSelectBurst({
                    id: burst.id,
                    segmentIds: burst.segmentIds,
                  });
                }}
                onFocus={() => setFocused(burst.id)}
                onKeyDown={(event) => move(event, burst.id)}
                className="group absolute cursor-pointer rounded-[8px] outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
                style={{
                  left: box.hit.left,
                  top: box.hit.top,
                  width: box.hit.width,
                  height: box.hit.height,
                  opacity: burstQuiet(burst, lit, hovered) ? FADED : 1,
                }}
              >
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute -translate-x-1/2 rounded-full bg-[var(--color-bg-canvas)] px-1.5 font-numeric text-[11px] leading-4 whitespace-nowrap text-[var(--color-text-secondary)]"
                  style={{ left: box.caption.left, top: box.caption.top }}
                >
                  {formatHops(burst.hops)}
                </span>
                {box.pills.map((pill) => (
                  <span
                    key={pill.laneId}
                    aria-hidden="true"
                    data-flagged={pill.flagged || undefined}
                    data-returning={pill.returning || undefined}
                    className="pointer-events-none absolute flex h-[17px] -translate-x-1/2 -translate-y-1/2 items-center rounded-full border border-[var(--color-icon-secondary)] bg-[var(--color-bg-canvas)] px-1.5 font-numeric text-[10.5px] leading-none whitespace-nowrap text-[var(--color-text-secondary)] group-hover:border-[var(--color-text-primary)] group-aria-pressed:border-[var(--color-bg-accent)] group-aria-pressed:text-[var(--color-text-primary)] data-[flagged]:border-[var(--color-bg-danger-solid)] data-[flagged]:text-[var(--tone-error-ink)] data-[returning]:border-dashed"
                    style={{ left: pill.left, top: pill.top }}
                  >
                    {pill.label}
                  </span>
                ))}
              </button>
            );
          })}
          {geometry.shown.map((place) => {
            if (geometry.burstBySegment.has(place.segment.id)) return null;
            if (
              view !== null &&
              (place.segment.start < view.start ||
                place.segment.start > view.end)
            )
              return null;
            const { segment } = place;
            const left = place.start - 6;
            const top = place.y - 8;
            const selected = selectedSegmentId === segment.id;
            return (
              <button
                key={segment.id}
                ref={(node) => remember(segment.id, node)}
                type="button"
                aria-label={segment.name}
                aria-pressed={selected}
                tabIndex={segment.id === tabStop ? 0 : -1}
                onClick={() => onSelectSegment(segment.id)}
                onFocus={() => setFocused(segment.id)}
                onKeyDown={(event) => move(event, segment.id)}
                className="group absolute cursor-pointer rounded-[4px] outline-none"
                style={{
                  left,
                  top,
                  width: place.finish - place.start + 12,
                  height: 16,
                  opacity: faded(segment) ? FADED : 1,
                }}
              >
                <span
                  className="pointer-events-none absolute"
                  style={{
                    left: place.badgeX - left,
                    top: place.badgeY - top,
                  }}
                >
                  <LaneChartBadge
                    returning={segment.returning}
                    flagged={segment.flagged}
                    data-selected={selected || undefined}
                    className="pointer-events-auto absolute size-[17px] -translate-x-1/2 -translate-y-1/2 border-[var(--color-icon-secondary)] text-[10.5px] group-hover:border-[var(--color-text-primary)] group-focus-visible:outline-2 group-focus-visible:outline-offset-2 group-focus-visible:outline-[var(--color-focus-ring)] data-[selected]:border-solid data-[selected]:border-[var(--color-bg-accent)] data-[selected]:bg-[var(--color-bg-accent)] data-[selected]:text-[var(--color-text-on-accent)]"
                  >
                    {segment.badge}
                  </LaneChartBadge>
                  {segment.note === undefined ? null : (
                    <span
                      className={cn(
                        'absolute top-0 -translate-y-1/2 text-[11px] leading-4 whitespace-nowrap text-[var(--color-text-secondary)]',
                        place.noteBefore ? 'right-[13px]' : 'left-[13px]',
                      )}
                    >
                      {segment.note}
                    </span>
                  )}
                </span>
              </button>
            );
          })}
        </>
      ) : null}
    </div>
  );
}

function Overview({
  width,
  end,
  view,
  segments,
  resetLabel,
  fullX,
  track,
  onViewChange,
}: {
  width: number;
  end: number;
  view: LaneChartWindow;
  segments: readonly LaneChartSegment[];
  resetLabel: string;
  fullX: (at: number) => number;
  track: number;
  onViewChange?: ((view: LaneChartWindow | null) => void) | undefined;
}) {
  const pan = useRef<{ x: number; start: number; width: number } | null>(null);
  const left = fullX(view.start);
  const span = Math.max(8, fullX(view.end) - left);
  return (
    <div className="relative" style={{ height: OVERVIEW }}>
      <div
        className="absolute top-0 left-0 z-10 flex h-full items-center px-3"
        style={{ width: LABEL_WIDTH }}
      >
        <Button
          type="button"
          variant="primary"
          size="compact"
          onClick={() => onViewChange?.(null)}
        >
          <ArrowLeft />
          {resetLabel}
        </Button>
      </div>
      <svg
        aria-hidden="true"
        width={width}
        height={OVERVIEW}
        className="pointer-events-none absolute inset-0"
      >
        {segments.map((segment) => (
          <line
            key={segment.id}
            x1={num(fullX(segment.start))}
            x2={num(Math.max(fullX(segment.end), fullX(segment.start) + 2))}
            y1={OVERVIEW / 2}
            y2={OVERVIEW / 2}
            strokeWidth={4}
            strokeLinecap="round"
            className="stroke-[var(--chart-1-hover)]"
            opacity={0.85}
          />
        ))}
      </svg>
      <div
        aria-hidden="true"
        className="absolute top-1 bottom-1 cursor-grab rounded-[3px] bg-[var(--color-bg-selected)] opacity-80 ring-1 ring-[var(--color-border-strong)] active:cursor-grabbing"
        style={{ left, width: span }}
        onPointerDown={(event) => {
          if (event.button !== 0 || onViewChange === undefined || track <= 0)
            return;
          event.stopPropagation();
          event.currentTarget.setPointerCapture(event.pointerId);
          pan.current = {
            x: event.clientX,
            start: view.start,
            width: view.end - view.start,
          };
        }}
        onPointerMove={(event) => {
          const current = pan.current;
          if (current === null || onViewChange === undefined || track <= 0)
            return;
          const delta = ((event.clientX - current.x) / track) * end;
          const start = Math.max(
            0,
            Math.min(current.start + delta, Math.max(0, end - current.width)),
          );
          onViewChange({ start, end: start + current.width });
        }}
        onPointerUp={() => {
          pan.current = null;
        }}
      />
    </div>
  );
}

// What each mark means, drawn as the chart draws it.
export function LaneChartLegend({
  labels,
  className,
}: {
  labels: {
    segment: string;
    flag: string;
    badge: string;
    returning: string;
    burst: string;
  };
  className?: string | undefined;
}) {
  return (
    <ul
      data-slot="lane-chart-legend"
      className={cn(
        'flex flex-wrap gap-x-5 gap-y-2 text-xs text-[var(--color-text-secondary)]',
        className,
      )}
    >
      <li className="inline-flex items-center gap-1.5">
        <svg aria-hidden="true" width={26} height={10}>
          <line
            x1={3}
            y1={5}
            x2={23}
            y2={5}
            strokeWidth={7}
            strokeLinecap="round"
            className="stroke-[var(--chart-1-hover)]"
          />
        </svg>
        {labels.segment}
      </li>
      <li className="inline-flex items-center gap-1.5">
        <svg aria-hidden="true" width={10} height={10}>
          <circle
            cx={5}
            cy={5}
            r={4}
            className="fill-[var(--color-bg-danger-solid)]"
          />
        </svg>
        {labels.flag}
      </li>
      <li className="inline-flex items-center gap-1.5">
        <LaneChartBadge
          aria-hidden="true"
          className="size-4 border-[var(--color-icon-secondary)] text-[10px] font-normal"
        >
          4
        </LaneChartBadge>
        {labels.badge}
      </li>
      <li className="inline-flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="w-[22px] border-t-2 border-dashed border-[var(--chart-1-hover)]"
        />
        {labels.returning}
      </li>
      <li className="inline-flex items-center gap-1.5">
        <svg aria-hidden="true" width={22} height={12}>
          <rect
            x={1.5}
            y={1.5}
            width={19}
            height={9}
            rx={3}
            fill="none"
            className="stroke-[var(--color-border-strong)]"
          />
        </svg>
        {labels.burst}
      </li>
    </ul>
  );
}

// A segment's number, as the chart draws it, for a list that names the same
// segments: dashed for a return, red for one with a flagged mark.
export function LaneChartBadge({
  returning,
  flagged,
  className,
  ...props
}: ComponentProps<'span'> & {
  returning?: boolean | undefined;
  flagged?: boolean | undefined;
}) {
  return (
    <span
      data-slot="lane-chart-badge"
      data-returning={returning === true || undefined}
      data-flagged={flagged === true || undefined}
      className={cn(
        'flex size-[22px] shrink-0 items-center justify-center rounded-full border border-[var(--color-border-strong)] bg-[var(--color-bg-canvas)] font-numeric text-[11px] leading-none font-semibold text-[var(--color-text-secondary)] data-[flagged]:border-[var(--color-bg-danger-solid)] data-[flagged]:text-[var(--tone-error-ink)] data-[returning]:border-dashed',
        className,
      )}
      {...props}
    />
  );
}

function burstQuiet(
  burst: LaneBurst,
  lit: (id: string) => boolean,
  hovered: string | null,
) {
  if (burst.segmentIds.every((id) => !lit(id))) return true;
  return (
    hovered !== null && burst.lanes.every((lane) => lane.laneId !== hovered)
  );
}

// Two decimals are finer than a pixel and keep the drawing short.
function num(value: number) {
  return Math.round(value * 100) / 100;
}

function prevClear(
  burst: LaneBurst,
  placed: readonly { segment: { id: string }; badgeX: number }[],
  plotLeft: number,
) {
  const members = new Set(burst.segmentIds);
  let previous = plotLeft;
  for (const place of placed) {
    if (members.has(place.segment.id)) continue;
    if (place.badgeX < burst.x0 && place.badgeX > previous)
      previous = place.badgeX;
  }
  return previous;
}

function nextClear(
  burst: LaneBurst,
  placed: readonly { segment: { id: string }; badgeX: number }[],
  plotRight: number,
) {
  const members = new Set(burst.segmentIds);
  let next = plotRight;
  for (const place of placed) {
    if (members.has(place.segment.id)) continue;
    if (place.badgeX > burst.x1 && place.badgeX < next) next = place.badgeX;
  }
  return next;
}

type BurstLayout = {
  hit: { left: number; top: number; width: number; height: number };
  bracket: { left: number; top: number; width: number; height: number };
  pills: readonly {
    laneId: string;
    label: string;
    left: number;
    top: number;
    flagged: boolean;
    returning: boolean;
  }[];
  caption: { left: number; top: number };
};

// The bracket frames the run. A wide run keeps each lane's pill on its own
// visits; a narrow one centres them on the bracket, so they cannot cover the
// next run.
function layoutBurst(
  burst: LaneBurst,
  y: (laneId: string) => number,
  prevX: number,
  nextX: number,
): BurstLayout {
  let minY = 0;
  let maxY = 0;
  burst.lanes.forEach((lane, index) => {
    const laneY = y(lane.laneId);
    if (index === 0 || laneY < minY) minY = laneY;
    if (index === 0 || laneY > maxY) maxY = laneY;
  });
  const bracketLeft = burst.x0 - 8;
  const bracketRight = Math.max(burst.x1, burst.x0 + 8) + 8;
  const bracketTop = minY - 24;
  const bracketBottom = maxY + 24;
  const wide = bracketRight - bracketLeft >= 96;
  const center = (bracketLeft + bracketRight) / 2;
  // A narrow run keeps its pills on the bracket, not in a column beside it,
  // so the column cannot cover the next run.
  const column = 56;
  const pillLeft = wide ? bracketLeft : center - column / 2;
  const pillRight = wide ? bracketRight : center + column / 2;
  const hitLeft = Math.max(prevX + 4, Math.min(bracketLeft, pillLeft));
  const hitRight = Math.min(nextX - 4, Math.max(bracketRight, pillRight));
  const pills = burst.lanes.map((lane) => ({
    laneId: lane.laneId,
    label: lane.label,
    left: (wide ? lane.x : center) - hitLeft,
    top: y(lane.laneId) + 12 - bracketTop,
    flagged: lane.flagged,
    returning: lane.returning,
  }));
  return {
    hit: {
      left: hitLeft,
      top: bracketTop,
      width: Math.max(8, hitRight - hitLeft),
      height: Math.max(8, bracketBottom - bracketTop),
    },
    bracket: {
      left: bracketLeft,
      top: bracketTop,
      width: Math.max(8, bracketRight - bracketLeft),
      height: Math.max(8, bracketBottom - bracketTop),
    },
    pills,
    caption: { left: center - hitLeft, top: 2 },
  };
}
