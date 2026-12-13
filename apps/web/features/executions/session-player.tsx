'use client';

import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FastForward,
  Maximize,
  Pause,
  Play,
} from 'lucide-react';
import { Button } from '@agentrail/ui/components/button';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@agentrail/ui/components/collapsible';
import {
  SegmentedControl,
  SegmentedControlItem,
} from '@agentrail/ui/components/segmented-control';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { cn } from '@agentrail/ui/lib/utils';
import { useLineTime, useWholeRunNetwork } from '../../api/simulations/queries';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure } from '../../lib/api-error-message';
import { journeyCopy, playerCopy as copy } from './copy';
import { secondsLabel } from './format';
import { pageAt, type BrowserPart } from './journey-browser';
import { BrowserStage } from './journey-browser-replay';
import type { JourneyReport } from './journey-report';
import { linearSeconds, ScrubPreview } from './journey-scrub-preview';
import { SURFACE_COLOURS } from './journey-style';
import { clock, shortAddress, stepLabel, type Journey } from './journey-view';
import {
  idleLeft,
  nearestRequest,
  playerRequests,
  scrubMarkers,
  type PlayerRequest,
  type ScrubMarker,
} from './player-model';
import { REPLAY_SPEEDS, type useReplay } from './use-replay';

type Replay = ReturnType<typeof useReplay>;

/**
 * The recording played back:
 * the browser on its stage, or a terminal for a step off it, with the idle
 * countdown or the idle just skipped over it, the scrubber
 * with its failure marks, the controls, the steps as moments, and the
 * attempt's requests behind Developer details. Every part runs on the
 * replay's one playhead.
 */
export function SessionPlayer({
  runId,
  journey,
  browser,
  report,
  replay,
  hovered,
  onHover,
}: {
  runId: string;
  journey: Journey;
  browser: BrowserPart | null;
  report: JourneyReport;
  replay: Replay;
  hovered: readonly number[] | null;
  onHover: (steps: readonly number[] | null) => void;
}) {
  const requests = useRequests(runId, journey.attempt, report);
  const read = requests.kind === 'read' ? requests.requests : NO_REQUESTS;
  const markers = useMemo(() => scrubMarkers(report, read), [report, read]);
  const [detailsOpen, setDetailsOpen] = useState(false);
  // The request a red mark named, scrolled to once the drawer shows it.
  const [named, setNamed] = useState<number | null>(null);
  const player = useRef<HTMLDivElement>(null);
  const hasBrowser =
    browser !== null && (browser.video || browser.pages.length > 0);
  const [scene, setScene] = useState(true);
  const [fullscreenError, setFullscreenError] = useState(false);
  const page = browser === null ? undefined : pageAt(browser, replay.playhead);
  const address = page ? shortAddress(page.url) : null;
  const fullscreen = async () => {
    if (player.current === null) return;
    if (!document.fullscreenEnabled) {
      setFullscreenError(true);
      return;
    }
    try {
      if (document.fullscreenElement === player.current)
        await document.exitFullscreen();
      else await player.current.requestFullscreen();
      setFullscreenError(false);
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
      setFullscreenError(true);
    }
  };
  const left = idleLeft(report, replay.playhead);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="grid min-w-0 grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,7fr)_minmax(0,3fr)]">
        <div
          ref={player}
          className="flex min-w-0 flex-col gap-2 rounded-md border bg-card p-2 fullscreen:justify-center"
        >
          <BrowserStage
            runId={runId}
            attempt={journey.attempt}
            browser={browser}
            showTerminal={scene}
            report={report}
            replay={replay}
          >
            {replay.skipped === null ? (
              left === null ? null : (
                // Not a live region: it changes every second while playing.
                <span className="absolute top-2 left-2 rounded bg-background/80 px-1.5 py-0.5 font-sans text-[11px] font-medium text-foreground">
                  {copy.idle(secondsLabel(Math.ceil(left)))}
                </span>
              )
            ) : (
              <span
                key={replay.skipped.at}
                role="status"
                className="absolute top-2 left-2 rounded bg-background/80 px-1.5 py-0.5 font-sans text-[11px] font-medium text-foreground motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-[var(--motion-menu-in)]"
              >
                {copy.skipped(secondsLabel(replay.skipped.seconds))}
              </span>
            )}
          </BrowserStage>
          <ScrubPreview
            runId={runId}
            attempt={journey.attempt}
            browser={browser}
            report={report}
            secondsAt={linearSeconds(report.seconds, 0)}
            className="relative"
          >
            <Scrubber
              report={report}
              replay={replay}
              markers={markers}
              requests={read}
              hovered={hovered}
              onHover={onHover}
              onRequest={(request) => {
                replay.seek(request.seconds);
                setNamed(request.seq);
                setDetailsOpen(true);
              }}
            />
          </ScrubPreview>
          <ControlBar
            report={report}
            replay={replay}
            address={address}
            scene={scene}
            onScene={hasBrowser ? () => setScene(!scene) : undefined}
            onFullscreen={() => void fullscreen()}
          />
          {fullscreenError ? (
            <p role="status" className="text-xs text-muted-foreground">
              {copy.fullscreenUnavailable}
            </p>
          ) : null}
        </div>
        <Moments report={report} replay={replay} browser={browser} />
      </div>
      <DeveloperDetails
        requests={requests}
        replay={replay}
        open={detailsOpen}
        onOpenChange={setDetailsOpen}
        named={named}
        onNamedShown={() => setNamed(null)}
      />
    </div>
  );
}

const NO_REQUESTS: readonly PlayerRequest[] = [];

type Requests =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly error: unknown; retry: () => void }
  | { readonly kind: 'unavailable'; readonly reason: string }
  | { readonly kind: 'read'; readonly requests: readonly PlayerRequest[] };

/**
 * The attempt's requests on the journey's clock. The network record keeps
 * wall-clock times and the journey seconds from its first step, so the
 * first step's own log line says when that was.
 */
function useRequests(
  runId: string,
  attempt: number,
  report: JourneyReport,
): Requests {
  const first = report.order[0]?.step;
  const network = useWholeRunNetwork(runId, attempt, true);
  const line = useLineTime(runId, attempt, first?.seq);
  const rows = network.kind === 'read' ? network.rows : null;
  const at = line.data;
  const placed = useMemo(
    () =>
      rows === null || at === undefined || at === null || first === undefined
        ? null
        : playerRequests(rows, at - first.startSeconds * 1000),
    [rows, at, first],
  );
  if (network.kind === 'failed')
    return { kind: 'failed', error: network.error, retry: network.retry };
  if (network.kind === 'unavailable')
    return { kind: 'unavailable', reason: network.reason };
  if (line.isError)
    return {
      kind: 'failed',
      error: line.error,
      retry: () => void line.refetch(),
    };
  // A journey with no steps has nothing to place requests against.
  if (first === undefined) return { kind: 'read', requests: NO_REQUESTS };
  // The journey was read from that very line, so the record must hold it.
  if (at === null)
    return {
      kind: 'failed',
      error: new Error(`Log line ${String(first.seq)} was not in the record.`),
      retry: () => void line.refetch(),
    };
  if (placed === null) return { kind: 'loading' };
  return { kind: 'read', requests: placed };
}

function percentOf(seconds: number, total: number) {
  return total > 0 ? (Math.min(Math.max(seconds, 0), total) / total) * 100 : 0;
}

/**
 * The run as one track, each step its own share of the time in its surface's
 * colour, the playhead on it and a red mark at each failed step and failed
 * request. It is a slider: click or drag to seek; ← and → go a step back or
 * on, Home and End to either end. A request's mark opens its row.
 */
function Scrubber({
  report,
  replay,
  markers,
  requests,
  hovered,
  onHover,
  onRequest,
}: {
  report: JourneyReport;
  replay: Replay;
  markers: readonly ScrubMarker[];
  requests: readonly PlayerRequest[];
  hovered: readonly number[] | null;
  onHover: (steps: readonly number[] | null) => void;
  onRequest: (request: PlayerRequest) => void;
}) {
  const total = report.seconds;
  const played = percentOf(replay.playhead, total);
  const bySeq = useMemo(
    () => new Map(requests.map((request) => [request.seq, request])),
    [requests],
  );
  const seekFromPointer = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width === 0) return;
    replay.seek(
      Math.min(Math.max((event.clientX - box.left) / box.width, 0), 1) * total,
    );
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') replay.step(-1);
    else if (event.key === 'ArrowRight' || event.key === 'ArrowUp')
      replay.step(1);
    else if (event.key === 'Home') replay.seek(0);
    else if (event.key === 'End') replay.seek(total);
    else return;
    event.preventDefault();
  };
  return (
    <div className="flex flex-col gap-1">
      <div className="relative h-2.5">
        {markers.map((marker) => {
          const request =
            marker.kind === 'request' ? bySeq.get(marker.seq) : undefined;
          const placed =
            marker.kind === 'step' ? report.order[marker.index] : undefined;
          const at = clock(Math.max(marker.seconds, 0));
          return (
            <button
              key={`${marker.kind}:${String(marker.kind === 'step' ? marker.index : marker.seq)}`}
              type="button"
              aria-label={
                request
                  ? copy.failedRequest(request.method, request.url, at)
                  : placed
                    ? copy.failedStep(stepLabel(placed.step, placed.stage), at)
                    : at
              }
              title={
                request
                  ? copy.failedRequest(request.method, request.url, at)
                  : undefined
              }
              onClick={() => {
                if (request) onRequest(request);
                else if (marker.kind === 'step') replay.select(marker.index);
              }}
              className="absolute top-0 -ml-1 size-2.5 cursor-pointer rounded-[2px] bg-[var(--color-bg-danger-solid)] shadow-[0_0_0_2px_var(--color-bg-canvas)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
              style={{ left: `${String(percentOf(marker.seconds, total))}%` }}
            />
          );
        })}
      </div>
      <div
        role="slider"
        tabIndex={0}
        aria-label={copy.scrubber}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={Math.min(replay.playhead, total)}
        aria-valuetext={`${clock(replay.playhead)} / ${clock(total)}`}
        className="relative h-3 w-full cursor-pointer touch-none rounded-sm outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          seekFromPointer(event);
        }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId))
            seekFromPointer(event);
        }}
        onKeyDown={onKeyDown}
      >
        {report.order.map(({ step }, index) => (
          <Segment
            key={`${String(step.seq)}:${step.input}`}
            index={index}
            surface={step.surface}
            left={percentOf(step.startSeconds, total)}
            width={percentOf(report.gaps[index] ?? 0, total)}
            current={index === replay.index}
            future={step.startSeconds > replay.playhead}
            lit={hovered?.includes(index) ?? false}
            onHover={onHover}
          />
        ))}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 -ml-0.5 h-5 w-1 -translate-y-1/2 rounded-sm bg-[var(--color-text-primary)] shadow-[0_0_0_2px_var(--color-bg-canvas)]"
          style={{ left: `${String(played)}%` }}
        />
      </div>
    </div>
  );
}

// One step's stretch of the track, drawn again only when its own marks
// change, not on every frame of a replay.
const Segment = memo(function Segment({
  index,
  surface,
  left,
  width,
  current,
  future,
  lit,
  onHover,
}: {
  index: number;
  surface: keyof typeof SURFACE_COLOURS;
  left: number;
  width: number;
  current: boolean;
  future: boolean;
  lit: boolean;
  onHover: (steps: readonly number[] | null) => void;
}) {
  return (
    <span
      aria-hidden="true"
      onPointerEnter={() => onHover([index])}
      onPointerLeave={() => onHover(null)}
      className={cn(
        'absolute inset-y-0 min-w-1 border-r border-[var(--color-bg-canvas)]',
        future && !lit && 'opacity-40',
        current
          ? 'ring-2 ring-foreground ring-inset'
          : lit && 'ring-1 ring-foreground ring-inset',
      )}
      style={{
        left: `${String(left)}%`,
        width: `${String(width)}%`,
        background: SURFACE_COLOURS[surface],
      }}
    />
  );
});

/** Play or pause, a step back or on, the time, Skip idle, and the speed. */
function ControlBar({
  report,
  replay,
  address,
  scene,
  onScene,
  onFullscreen,
}: {
  report: JourneyReport;
  replay: Replay;
  address: string | null;
  scene: boolean;
  onScene: (() => void) | undefined;
  onFullscreen: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        size="icon-sm"
        variant="outline"
        aria-label={replay.playing ? copy.pause : copy.play}
        disabled={report.order.length === 0}
        onClick={replay.playing ? replay.pause : replay.play}
      >
        {replay.playing ? (
          <Pause aria-hidden="true" />
        ) : (
          <Play aria-hidden="true" />
        )}
      </Button>
      <Button
        type="button"
        size="icon-sm"
        variant="outline"
        aria-label={copy.previous}
        disabled={replay.index === 0}
        onClick={() => replay.step(-1)}
      >
        <ChevronLeft aria-hidden="true" />
      </Button>
      <Button
        type="button"
        size="icon-sm"
        variant="outline"
        aria-label={copy.next}
        disabled={replay.index >= report.order.length - 1}
        onClick={() => replay.step(1)}
      >
        <ChevronRight aria-hidden="true" />
      </Button>
      <span className="font-numeric text-[12.5px] leading-[15px] font-medium whitespace-nowrap text-[var(--color-text-primary)] tabular-nums">
        {clock(Math.min(replay.playhead, report.seconds))}
        <span className="text-[var(--color-text-tertiary)]">
          {' / '}
          {clock(report.seconds)}
        </span>
      </span>
      {address ? (
        <span
          className="max-w-32 truncate text-xs text-muted-foreground"
          title={address}
        >
          {address}
        </span>
      ) : null}
      {onScene ? (
        <Button
          type="button"
          size="compact"
          variant="ghost"
          aria-pressed={scene}
          onClick={onScene}
        >
          {copy.scene}
        </Button>
      ) : null}
      <Button
        type="button"
        size="compact"
        variant="ghost"
        aria-pressed={replay.skipIdle}
        disabled={report.order.length === 0}
        onClick={() => replay.setSkipIdle(!replay.skipIdle)}
        className="ml-auto"
      >
        <FastForward aria-hidden="true" />
        {copy.skipIdle}
      </Button>
      <SegmentedControl
        aria-label={copy.speed}
        value={String(replay.speed)}
        onValueChange={(value) => {
          const speed = REPLAY_SPEEDS.find((one) => String(one) === value);
          if (speed !== undefined) replay.setSpeed(speed);
        }}
        className="shrink-0 flex-nowrap"
      >
        {REPLAY_SPEEDS.map((speed) => (
          <SegmentedControlItem key={speed} value={String(speed)}>
            {copy.speedOf(speed)}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        aria-label={copy.fullscreen}
        onClick={onFullscreen}
      >
        <Maximize aria-hidden="true" />
      </Button>
    </div>
  );
}

/**
 * Keeps the row marked `data-current` in view inside its own scroller, never
 * scrolling the page around it. `named`, when set, is a row's `data-seq` to
 * bring to the top once, after which `onNamedShown` is told.
 */
function useCurrentInView(
  key: number,
  named: number | null = null,
  onNamedShown?: () => void,
) {
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = scroller.current;
    const row = box?.querySelector<HTMLElement>('[data-current="true"]');
    if (!box || !row) return;
    const top = row.offsetTop - box.offsetTop;
    if (top < box.scrollTop) box.scrollTop = top;
    else if (top + row.offsetHeight > box.scrollTop + box.clientHeight)
      box.scrollTop = top + row.offsetHeight - box.clientHeight;
  }, [key]);
  useEffect(() => {
    if (named === null) return;
    const box = scroller.current;
    const row = box?.querySelector<HTMLElement>(
      `[data-seq="${String(named)}"]`,
    );
    if (box && row) box.scrollTop = row.offsetTop - box.offsetTop;
    onNamedShown?.();
  }, [named, onNamedShown]);
  return scroller;
}

/** Groups consecutive events on the same recorded page or off-browser stage. */
function Moments({
  browser,
  report,
  replay,
}: {
  browser: BrowserPart | null;
  report: JourneyReport;
  replay: Replay;
}) {
  const scenes = useMemo(() => {
    const groups: {
      key: string;
      label: string;
      start: number;
      steps: number[];
    }[] = [];
    report.order.forEach(({ step, stage }, index) => {
      const page =
        browser !== null && step.action === 'browse'
          ? pageAt(browser, step.startSeconds)
          : undefined;
      const label = page
        ? shortAddress(page.url)
        : journeyCopy.shortStages[stage];
      const key = page ? `page:${String(page.seconds)}:${page.url}` : stage;
      const last = groups.at(-1);
      if (last?.key === key) last.steps.push(index);
      else
        groups.push({ key, label, start: step.startSeconds, steps: [index] });
    });
    return groups;
  }, [browser, report]);
  const activeScene = scenes.findIndex((scene) =>
    scene.steps.includes(replay.index),
  );
  const scroller = useCurrentInView(activeScene);
  return (
    <section aria-labelledby="player-moments" className="min-w-0">
      <h3 id="player-moments" className="mb-3 text-sm font-semibold">
        {copy.moments}
        <span className="ml-2 font-normal text-muted-foreground">
          {activeScene + 1}/{scenes.length}
        </span>
      </h3>
      <div ref={scroller} className="relative max-h-96 overflow-y-auto px-1">
        <ol>
          {scenes.map((scene, index) => {
            const current = index === activeScene;
            const at = clock(scene.start);
            return (
              <li
                key={scene.steps[0]}
                data-current={current}
                className="border-l border-border"
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="compact"
                  className="w-full min-w-0 justify-start gap-2"
                  aria-label={copy.momentAt(scene.label, at)}
                  aria-current={current ? 'step' : undefined}
                  onClick={() => {
                    const first = scene.steps[0];
                    if (first !== undefined) replay.select(first);
                  }}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      'size-2 shrink-0 rounded-full border',
                      current &&
                        'border-[var(--color-text-accent)] bg-[var(--color-text-accent)]',
                    )}
                  />
                  <span className="min-w-0 flex-1 truncate text-left">
                    {scene.label}
                  </span>
                  {current && replay.playing ? (
                    <span className="text-xs text-[var(--color-text-accent)]">
                      {copy.playing}
                    </span>
                  ) : null}
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {at}
                  </span>
                </Button>
                {current ? (
                  <ol className="ml-4 border-l border-border">
                    {scene.steps.map((stepIndex) => {
                      const placed = report.order[stepIndex];
                      if (!placed) return null;
                      const label = stepLabel(placed.step, placed.stage);
                      const active = stepIndex === replay.index;
                      const stepAt = clock(placed.step.startSeconds);
                      return (
                        <li key={placed.step.seq}>
                          <Button
                            type="button"
                            variant="ghost"
                            size="compact"
                            className={cn(
                              'w-full justify-start gap-2 text-xs',
                              active && 'bg-accent',
                              placed.step.failed
                                ? 'text-destructive'
                                : active
                                  ? 'text-accent-foreground'
                                  : 'text-muted-foreground',
                            )}
                            aria-label={
                              placed.step.failed
                                ? copy.failedStep(label, stepAt)
                                : copy.momentAt(label, stepAt)
                            }
                            aria-current={active ? 'step' : undefined}
                            onClick={() => replay.select(stepIndex)}
                          >
                            <span className="min-w-0 flex-1 truncate text-left">
                              {label}
                            </span>
                            <span className="tabular-nums">{stepAt}</span>
                          </Button>
                        </li>
                      );
                    })}
                  </ol>
                ) : null}
              </li>
            );
          })}
        </ol>
      </div>
    </section>
  );
}

/**
 * Collapsed: how many requests the agent made, and a red "errors" when one
 * failed. Open: one row each, the one nearest the playhead marked; a row
 * moves the playhead to when it began.
 */
function DeveloperDetails({
  requests,
  replay,
  open,
  onOpenChange,
  named,
  onNamedShown,
}: {
  requests: Requests;
  replay: Replay;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  named: number | null;
  onNamedShown: () => void;
}) {
  const read = requests.kind === 'read' ? requests.requests : null;
  const failed = read?.some((request) => request.failed) ?? false;
  return (
    <Collapsible
      open={open}
      onOpenChange={onOpenChange}
      className="overflow-hidden rounded-md border border-[var(--color-border-menu)]"
    >
      <CollapsibleTrigger asChild>
        <button
          type="button"
          className="group flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left text-[13px] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
        >
          <ChevronDown
            aria-hidden="true"
            className="size-3.5 text-[var(--color-icon-secondary)] transition-transform group-data-[state=closed]:-rotate-90 motion-reduce:transition-none"
          />
          <span className="font-semibold">{copy.details}</span>
          {read === null ? null : (
            <span className="text-muted-foreground">
              {copy.requests(read.length)}
            </span>
          )}
          {failed ? (
            <span className="text-xs font-medium text-[var(--color-text-danger)]">
              {copy.errors}
            </span>
          ) : null}
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="border-t border-[var(--color-border-menu)]">
          {requests.kind === 'loading' ? (
            <div role="status" className="p-3">
              <span className="sr-only">{copy.loadingRequests}</span>
              <Skeleton aria-hidden="true" className="h-20 w-full" />
            </div>
          ) : requests.kind === 'failed' ? (
            <div className="p-3">
              <RequestError
                error={requests.error}
                message={readFailure(requests.error, copy.requestsUnavailable)}
                retry={requests.retry}
              />
            </div>
          ) : requests.kind === 'unavailable' ? (
            <p className="p-3 text-[13px] text-muted-foreground">
              {requests.reason}
            </p>
          ) : requests.requests.length === 0 ? (
            <p className="p-3 text-[13px] text-muted-foreground">
              {copy.noRequests}
            </p>
          ) : (
            <RequestRows
              requests={requests.requests}
              replay={replay}
              named={named}
              onNamedShown={onNamedShown}
            />
          )}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

function RequestRows({
  requests,
  replay,
  named,
  onNamedShown,
}: {
  requests: readonly PlayerRequest[];
  replay: Replay;
  named: number | null;
  onNamedShown: () => void;
}) {
  const nearest = nearestRequest(requests, replay.playhead);
  // A red mark's row is brought into view once the drawer has drawn it.
  const scroller = useCurrentInView(nearest, named, onNamedShown);
  return (
    <div ref={scroller} className="relative max-h-64 overflow-y-auto">
      <table className="w-full table-fixed text-[13px]">
        <thead className="sticky top-0 bg-card text-xs text-muted-foreground">
          <tr className="border-b border-[var(--color-border-subtle)]">
            <th className="w-20 px-3 py-1.5 text-left font-normal">
              {copy.method}
            </th>
            <th className="px-3 py-1.5 text-left font-normal">
              {copy.request}
            </th>
            <th className="w-20 px-3 py-1.5 text-left font-normal">
              {copy.status}
            </th>
            <th className="w-32 px-3 py-1.5 text-left font-normal">
              {copy.time}
            </th>
          </tr>
        </thead>
        <tbody>
          {requests.map((request, index) => {
            const current = index === nearest;
            return (
              <tr
                key={request.seq}
                data-seq={request.seq}
                data-current={current}
                aria-current={current ? 'true' : undefined}
                tabIndex={0}
                onClick={() => replay.seek(request.seconds)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' && event.key !== ' ') return;
                  event.preventDefault();
                  replay.seek(request.seconds);
                }}
                className={cn(
                  'cursor-pointer border-b border-[var(--color-border-subtle)] last:border-b-0 hover:bg-[var(--color-bg-subtle)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]',
                  current && 'bg-[var(--color-bg-highlight)]',
                )}
              >
                <td className="px-3 py-1.5 font-mono text-xs">
                  {request.method}
                </td>
                <td
                  className="truncate px-3 py-1.5 font-mono text-xs"
                  title={request.url}
                >
                  {request.url}
                </td>
                <td
                  className={cn(
                    'px-3 py-1.5 font-mono text-xs',
                    request.failed && 'text-[var(--color-text-danger)]',
                  )}
                >
                  {request.status ?? copy.noResponse}
                </td>
                <td className="px-3 py-1.5 font-mono text-xs whitespace-nowrap tabular-nums">
                  {clock(Math.max(request.seconds, 0))}
                  <span className="ml-2 text-muted-foreground">
                    {copy.took(request.ms)}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
