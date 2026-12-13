'use client';

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@agentrail/ui/components/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@agentrail/ui/components/popover';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@agentrail/ui/components/tooltip';
import { cn } from '@agentrail/ui/lib/utils';
import { useBrowserFile } from '../../api/simulations/queries';
import { browserCopy as copy } from './copy';
import { secondsLabel } from './format';
import {
  flightPath,
  wentBack,
  type BrowserPart,
  type FlightBox,
} from './journey-browser';
import type { JourneyReport } from './journey-report';
import { PageShot } from './journey-page-shot';
import { SURFACE_COLOURS } from './journey-style';
import { clock, shortAddress } from './journey-view';
import { useBlobSource } from './use-blob-source';
import type { useReplay } from './use-replay';

type Replay = ReturnType<typeof useReplay>;

// The map's measures, in its own units.
const LANE = 96;
const LABELS = 150;
const BOX = { width: 104, height: 60 };
const COLUMN = 120;
const NAME_CHARS = 18;
// A box's outline: the current one, one lit from elsewhere, any other.
const BOX_EDGE = {
  current: { stroke: 'var(--foreground)', strokeWidth: 2 },
  lit: { stroke: 'var(--foreground)', strokeWidth: 1.5 },
  plain: { stroke: 'var(--color-border-menu)', strokeWidth: 1 },
} as const;
// How long a pointer rests on a page's box before its preview shows.
const PREVIEW_DELAY_MS = 400;

/**
 * Every place the agent went, on one map (`journey-browser.ts`): its lanes,
 * boxes and arrows are worked out once from the journey, and the playhead
 * only marks which box is the current one and which are still to come.
 * Boxes and arrows are memoised on those two marks alone, so a playing
 * replay re-renders only the ones whose marks change (measured: every box,
 * arrow and thumbnail re-rendered on each animation frame before). A
 * page's thumbnail is read only once its box scrolls into view; its full
 * screenshot only when its preview or its card opens.
 */
export function FlightPathView({
  runId,
  attempt,
  browser,
  report,
  replay,
  onPlay,
  hovered,
  onHover,
}: {
  runId: string;
  attempt: number;
  browser: BrowserPart;
  report: JourneyReport;
  replay: Replay;
  onPlay: () => void;
  hovered: readonly number[] | null;
  onHover: (steps: readonly number[] | null) => void;
}) {
  const path = useMemo(() => flightPath(report, browser), [report, browser]);
  const layout = useMemo(() => {
    const places = new Map(
      path.boxes.map((box) => [
        box.key,
        {
          box,
          x: LABELS + box.column * COLUMN,
          y: path.lanes.indexOf(box.surface) * LANE + 18,
        },
      ]),
    );
    return {
      places,
      width: LABELS + path.boxes.length * COLUMN + 20,
      height: path.lanes.length * LANE + 10,
    };
  }, [path]);
  const total = path.split.yours + path.split.competitor + path.split.other;
  const percent = (seconds: number) =>
    total === 0 ? 0 : (seconds / total) * 100;
  const yourSurfaces = path.lanes.filter(
    (lane) => lane !== 'computer' && lane !== 'other',
  );
  const startOf = (step: number) => report.order[step]?.step.startSeconds ?? 0;
  // When each box's place was used, for its card: worked out once.
  const visits = useMemo(
    () =>
      new Map(
        path.boxes.map((box) => [
          box.key,
          box.steps.map((step) => report.order[step]?.step.startSeconds ?? 0),
        ]),
      ),
    [path, report],
  );
  // What each went-back arrow says, worked out once, not on every frame.
  const notes = useMemo(
    () =>
      path.edges.map((edge) => {
        const back = wentBack(path, edge);
        return back === null
          ? null
          : copy.wentBackTo(
              back.place,
              back.after,
              clock(report.order[edge.step]?.step.startSeconds ?? 0),
            );
      }),
    [path, report],
  );
  // Stable, for the memoised boxes: `select` and `play` are.
  const { select, play } = replay;
  const playFrom = useCallback(
    (step: number) => {
      onPlay();
      select(step);
      play();
    },
    [onPlay, select, play],
  );

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <dl className="grid grid-cols-[minmax(0,3fr)_repeat(3,minmax(0,1fr))] gap-3">
        <div className="flex flex-col gap-1.5">
          <dt className="text-xs text-[var(--color-icon-secondary)]">
            {copy.split.title}
          </dt>
          <dd className="flex flex-col gap-1.5">
            <span className="text-lg font-semibold">
              {Math.round(percent(path.split.yours))}%{' '}
              <span className="text-xs font-normal text-[var(--color-icon-secondary)]">
                {copy.split.on}
              </span>
            </span>
            <span className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted">
              <span
                style={{
                  width: `${String(percent(path.split.yours))}%`,
                  background: SURFACE_COLOURS.website,
                }}
              />
              <span
                style={{
                  width: `${String(percent(path.split.competitor))}%`,
                  background: SURFACE_COLOURS.signup,
                }}
              />
              <span
                style={{
                  width: `${String(percent(path.split.other))}%`,
                  background: SURFACE_COLOURS.other,
                }}
              />
            </span>
            <span className="flex flex-wrap gap-x-3 text-xs text-[var(--color-icon-secondary)]">
              <span>{copy.split.yours(secondsLabel(path.split.yours))}</span>
              {path.split.competitor > 0 ? (
                <span>
                  {copy.split.competitor(secondsLabel(path.split.competitor))}
                </span>
              ) : null}
              <span>{copy.split.other(secondsLabel(path.split.other))}</span>
            </span>
          </dd>
        </div>
        <div className="flex flex-col gap-1.5">
          <dt className="text-xs text-[var(--color-icon-secondary)]">
            {copy.surfacesUsed}
          </dt>
          <dd className="flex flex-col gap-1">
            <span className="text-lg font-semibold">{yourSurfaces.length}</span>
            <span className="text-xs text-[var(--color-icon-secondary)]">
              {yourSurfaces.map((lane) => copy.surfaces[lane]).join(' · ')}
            </span>
          </dd>
        </div>
        <div className="flex flex-col gap-1.5">
          <dt className="text-xs text-[var(--color-icon-secondary)]">
            {copy.switched}
          </dt>
          <dd className="text-lg font-semibold">{copy.times(path.switches)}</dd>
        </div>
        <div className="flex flex-col gap-1.5">
          <dt className="text-xs text-[var(--color-icon-secondary)]">
            {copy.wentBack}
          </dt>
          <dd className="flex flex-col gap-1">
            <span className="text-lg font-semibold">
              {copy.times(path.backs)}
            </span>
            <span className="text-xs text-[var(--color-icon-secondary)]">
              {copy.wentBackNote(path.backs)}
            </span>
          </dd>
        </div>
      </dl>
      <div className="overflow-x-auto rounded-md border border-[var(--color-border-menu)]">
        <svg
          role="img"
          aria-label={copy.mapLabel}
          width={layout.width}
          height={layout.height}
          viewBox={`0 0 ${String(layout.width)} ${String(layout.height)}`}
        >
          <defs>
            <marker
              id="flight-arrow"
              viewBox="0 0 8 8"
              refX="7"
              refY="4"
              markerWidth="7"
              markerHeight="7"
              orient="auto"
            >
              <path d="M0,0 L8,4 L0,8 z" fill="var(--color-icon-secondary)" />
            </marker>
          </defs>
          {path.lanes.map((lane, index) => {
            const steps = path.boxes
              .filter((box) => box.surface === lane)
              .reduce((sum, box) => sum + box.steps.length, 0);
            return (
              <g key={lane}>
                <rect
                  x={0}
                  y={index * LANE + 4}
                  width={layout.width}
                  height={LANE - 8}
                  rx={4}
                  fill="var(--muted)"
                />
                <rect
                  x={0}
                  y={index * LANE + 4}
                  width={4}
                  height={LANE - 8}
                  fill={SURFACE_COLOURS[lane]}
                />
                <text
                  x={14}
                  y={index * LANE + 30}
                  className="fill-foreground text-xs font-semibold"
                >
                  {copy.surfaces[lane]}
                </text>
                <text
                  x={14}
                  y={index * LANE + 46}
                  className="fill-[var(--color-icon-secondary)] text-[11px]"
                >
                  {`${copy.steps(steps)} · ${copy.surfaceNotes[lane]}`}
                </text>
              </g>
            );
          })}
          {path.edges.map((edge, index) => {
            const from = layout.places.get(edge.from);
            const to = layout.places.get(edge.to);
            if (from === undefined || to === undefined) return null;
            return (
              <Edge
                key={index}
                from={from}
                to={to}
                back={edge.back}
                future={startOf(edge.step) > replay.playhead}
                note={notes[index] ?? null}
              />
            );
          })}
          {[...layout.places.values()].map(({ box, x, y }) => (
            <Box
              key={box.key}
              runId={runId}
              attempt={attempt}
              box={box}
              x={x}
              y={y}
              visits={visits.get(box.key) ?? []}
              current={box.steps.includes(replay.index)}
              future={startOf(box.steps[0] ?? 0) > replay.playhead}
              lit={hovered?.some((step) => box.steps.includes(step)) ?? false}
              onSelect={select}
              onPlayFrom={playFrom}
              onHover={onHover}
            />
          ))}
        </svg>
      </div>
      <p className="text-xs text-[var(--color-icon-secondary)]">{copy.note}</p>
    </div>
  );
}

// One arrow; re-rendered only when whether it is still to come changes.
// One that went back is red and dashed, and pointing at it or focusing it
// says where it went back to, how many steps after it was last there, and
// when; a wider, unseen stroke under it is what the pointer hits, so the
// thin line is easy to reach.
const Edge = memo(function Edge({
  from,
  to,
  back,
  future,
  note,
}: {
  from: { x: number; y: number };
  to: { x: number; y: number };
  back: boolean;
  future: boolean;
  note: string | null;
}) {
  const x1 = from.x + BOX.width;
  const y1 = from.y + BOX.height / 2;
  const x2 = to.x;
  const y2 = to.y + BOX.height / 2;
  // Forward: a curve between the boxes' sides; back: a loop under them.
  const d =
    x2 > x1
      ? `M${String(x1)},${String(y1)} C${String(x1 + 30)},${String(y1)} ${String(x2 - 30)},${String(y2)} ${String(x2)},${String(y2)}`
      : `M${String(from.x + BOX.width / 2)},${String(from.y + BOX.height)} C${String(from.x + BOX.width / 2)},${String(from.y + BOX.height + 40)} ${String(to.x + BOX.width / 2)},${String(to.y + BOX.height + 40)} ${String(to.x + BOX.width / 2)},${String(to.y + BOX.height)}`;
  const line = (
    <path
      d={d}
      fill="none"
      markerEnd="url(#flight-arrow)"
      stroke={
        back ? 'var(--color-bg-danger-solid)' : 'var(--color-icon-secondary)'
      }
      strokeWidth={1.5}
      strokeDasharray={back ? '5 4' : undefined}
      pointerEvents="none"
      className={cn(note === null && future && 'opacity-30')}
    />
  );
  if (note === null) return line;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <g
          tabIndex={0}
          role="img"
          aria-label={note}
          className={cn(
            'cursor-default outline-none hover:[&>path:last-child]:[stroke-width:2.5] focus-visible:[&>path:last-child]:stroke-[var(--color-focus-ring)] focus-visible:[&>path:last-child]:[stroke-width:2.5]',
            future && 'opacity-30',
          )}
        >
          <path
            d={d}
            fill="none"
            stroke="transparent"
            strokeWidth={14}
            pointerEvents="stroke"
          />
          {line}
        </g>
      </TooltipTrigger>
      <TooltipContent>{note}</TooltipContent>
    </Tooltip>
  );
});

/**
 * One place on the map; re-rendered only when whether it is current or
 * still to come changes. A page's box previews its screenshot when the
 * pointer rests on it, and opens a card on a click or Enter: the screenshot
 * large, its address, when it was visited, and Play from here. Any other
 * box moves the replay to its first use. Pointing at it or focusing it
 * lights its steps on the timeline and the strip, through the same pointer
 * events as its preview, with no second tooltip.
 */
const Box = memo(function Box({
  runId,
  attempt,
  box,
  x,
  y,
  visits,
  current,
  future,
  lit,
  onSelect,
  onPlayFrom,
  onHover,
}: {
  runId: string;
  attempt: number;
  box: FlightBox;
  x: number;
  y: number;
  visits: readonly number[];
  current: boolean;
  future: boolean;
  lit: boolean;
  onSelect: (step: number) => void;
  onPlayFrom: (step: number) => void;
  onHover: (steps: readonly number[] | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const first = box.steps[0] ?? 0;
  const name =
    box.label.length > NAME_CHARS + 1
      ? `${box.label.slice(0, NAME_CHARS)}…`
      : box.label;
  const drawn = (
    <g
      role="button"
      tabIndex={0}
      aria-label={copy.boxLabel(
        box.label,
        copy.surfaces[box.surface],
        box.times,
      )}
      aria-current={current ? 'step' : undefined}
      onClick={box.url === null ? () => onSelect(first) : undefined}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          if (box.url === null) onSelect(first);
          else setOpen(true);
        }
      }}
      onPointerEnter={() => onHover(box.steps)}
      onPointerLeave={() => onHover(null)}
      onFocus={() => onHover(box.steps)}
      onBlur={() => onHover(null)}
      className={cn(
        'cursor-pointer outline-none focus-visible:[&>rect:first-child]:stroke-[var(--color-focus-ring)]',
        future && !lit && 'opacity-40',
      )}
    >
      <rect
        x={x}
        y={y}
        width={BOX.width}
        height={BOX.height}
        rx={4}
        fill="var(--card)"
        {...BOX_EDGE[current ? 'current' : lit ? 'lit' : 'plain']}
      />
      {box.screenshot !== null ? (
        <Thumbnail
          runId={runId}
          attempt={attempt}
          screenshot={box.screenshot}
          x={x}
          y={y}
        />
      ) : box.url !== null ? (
        <NoThumbnail x={x} y={y} />
      ) : null}
      <text
        x={x + 6}
        y={y + BOX.height - 7}
        className="fill-foreground text-[10.5px]"
      >
        <title>{box.label}</title>
        {name}
      </text>
      {box.times > 1 ? (
        <g>
          <rect
            x={x + BOX.width - 26}
            y={y - 8}
            width={26}
            height={16}
            rx={3}
            fill="var(--foreground)"
          />
          <text
            x={x + BOX.width - 13}
            y={y + 4}
            textAnchor="middle"
            className="fill-background text-[10px]"
          >
            {copy.times(box.times)}
          </text>
        </g>
      ) : null}
      {box.failed ? (
        <circle
          cx={x + 8}
          cy={y + 8}
          r={5}
          fill="var(--color-bg-danger-solid)"
        />
      ) : null}
    </g>
  );
  if (box.url === null) return drawn;
  const url = box.url;
  const trigger = <PopoverTrigger asChild>{drawn}</PopoverTrigger>;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      {box.screenshot === null ? (
        trigger
      ) : (
        <Tooltip
          delayDuration={PREVIEW_DELAY_MS}
          {...(open ? { open: false } : {})}
        >
          <TooltipTrigger asChild>{trigger}</TooltipTrigger>
          <TooltipContent side="top" className="max-w-none p-1">
            <PageShot
              runId={runId}
              attempt={attempt}
              screenshot={box.screenshot}
              alt={copy.pageShot(shortAddress(url))}
              className="w-72"
            />
          </TooltipContent>
        </Tooltip>
      )}
      <PopoverContent
        side="bottom"
        align="start"
        collisionPadding={12}
        className="flex w-96 flex-col gap-3"
      >
        {box.screenshot === null ? (
          <p className="flex aspect-[1280/800] w-full items-center justify-center rounded bg-muted text-[13px] text-muted-foreground">
            {copy.noScreenshot}
          </p>
        ) : (
          <PageShot
            runId={runId}
            attempt={attempt}
            screenshot={box.screenshot}
            alt={copy.pageShot(shortAddress(url))}
            className="w-full"
          />
        )}
        <p className="truncate font-mono text-xs text-foreground" title={url}>
          {url}
        </p>
        <div className="flex flex-col gap-1 text-xs text-[var(--color-icon-secondary)]">
          <span>{copy.visited(box.times)}</span>
          <span className="font-mono">
            {visits.map((seconds) => clock(seconds)).join(' · ')}
          </span>
        </div>
        <Button
          type="button"
          size="sm"
          variant="primary"
          className="self-start"
          onClick={() => {
            setOpen(false);
            onPlayFrom(first);
          }}
        >
          {copy.playFrom}
        </Button>
      </PopoverContent>
    </Popover>
  );
});

// A page the browser has no screenshot of (one only fetched), said so in
// its thumbnail's place.
function NoThumbnail({ x, y }: { x: number; y: number }) {
  return (
    <>
      <rect
        x={x + 3}
        y={y + 3}
        width={BOX.width - 6}
        height={BOX.height - 22}
        fill="var(--muted)"
      />
      <text
        x={x + BOX.width / 2}
        y={y + (BOX.height - 22) / 2 + 6}
        textAnchor="middle"
        className="fill-[var(--color-icon-secondary)] text-[10px]"
      >
        {copy.noShot}
      </text>
    </>
  );
}

// A page's screenshot, read once its box is in view and kept by the query
// cache, so scrolling back does not read it again.
function Thumbnail({
  runId,
  attempt,
  screenshot,
  x,
  y,
}: {
  runId: string;
  attempt: number;
  screenshot: number;
  x: number;
  y: number;
}) {
  const anchor = useRef<SVGRectElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const element = anchor.current;
    if (element === null || seen) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setSeen(true);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [seen]);
  const file = useBrowserFile(
    runId,
    attempt,
    `screenshots/${String(screenshot)}.png`,
    { enabled: seen },
  );
  return (
    <>
      <rect
        ref={anchor}
        x={x + 3}
        y={y + 3}
        width={BOX.width - 6}
        height={BOX.height - 22}
        fill="var(--muted)"
      />
      {file.data === undefined ? null : (
        <Thumb blob={file.data} x={x + 3} y={y + 3} />
      )}
    </>
  );
}

function Thumb({ blob, x, y }: { blob: Blob; x: number; y: number }) {
  const image = useRef<SVGImageElement>(null);
  useBlobSource(image, blob);
  return (
    <image
      ref={image}
      x={x}
      y={y}
      width={BOX.width - 6}
      height={BOX.height - 22}
      preserveAspectRatio="xMidYMin slice"
    />
  );
}
