'use client';

import {
  memo,
  useEffect,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { useBrowserFile } from '../../api/simulations/queries';
import { browserCopy as copy } from './copy';
import { pageAt, SCREEN, type BrowserPart } from './journey-browser';
import { stepAt, type JourneyReport } from './journey-report';
import { SURFACE_COLOURS } from './journey-style';
import { clock, stepLabel } from './journey-view';
import { useBlobSource } from './use-blob-source';

// How long the pointer rests on a moment before its screenshot is read, so
// sweeping across the strip reads none of the pages it passes.
const SETTLE_MS = 120;
const CARD_WIDTH = 176;

/** Maps a pointer's x to the run's seconds, measured once when the pointer enters. */
export type SecondsAt = (element: HTMLElement) => (clientX: number) => number;

/**
 * A video player's hover preview over a strip or scrubber: the moment under
 * the pointer, as the page the browser showed then (`pageAt`) or, off the
 * browser, the step's surface and label, with its time. Sizes are read once
 * when the pointer enters; each move after that only sets the card's
 * position, once per animation frame, and moves it by transform, so a sweep
 * never lays the page out again.
 */
export function ScrubPreview({
  runId,
  attempt,
  browser,
  report,
  secondsAt,
  className,
  children,
}: {
  runId: string;
  attempt: number;
  browser: BrowserPart | null;
  report: JourneyReport;
  secondsAt: SecondsAt;
  className?: string;
  children: ReactNode;
}) {
  const measured = useRef<{
    left: number;
    width: number;
    seconds: (clientX: number) => number;
  } | null>(null);
  const frame = useRef<number | null>(null);
  const [at, setAt] = useState<{ seconds: number; x: number } | null>(null);

  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    },
    [],
  );

  const onPointerEnter = (event: PointerEvent<HTMLDivElement>) => {
    const element = event.currentTarget;
    const box = element.getBoundingClientRect();
    measured.current = {
      left: box.left,
      width: box.width,
      seconds: secondsAt(element),
    };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const clientX = event.clientX;
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      const place = measured.current;
      if (place === null) return;
      const half = CARD_WIDTH / 2;
      const x = Math.min(
        Math.max(clientX - place.left - half, 0),
        Math.max(place.width - CARD_WIDTH, 0),
      );
      setAt({ seconds: place.seconds(clientX), x });
    });
  };
  const onPointerLeave = () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    measured.current = null;
    setAt(null);
  };

  return (
    <div
      className={className}
      onPointerEnter={onPointerEnter}
      onPointerMove={onPointerMove}
      onPointerLeave={onPointerLeave}
    >
      {children}
      {at === null ? null : (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute bottom-full left-0 z-20 mb-2"
          style={{
            width: CARD_WIDTH,
            transform: `translateX(${String(at.x)}px)`,
          }}
        >
          <PreviewCard
            runId={runId}
            attempt={attempt}
            browser={browser}
            report={report}
            seconds={at.seconds}
          />
        </div>
      )}
    </div>
  );
}

/** The scrubber's track: x across it is the run's time, end to end. */
export const linearSeconds =
  (total: number, inset: number): SecondsAt =>
  (element) => {
    const box = element.getBoundingClientRect();
    const width = Math.max(box.width - inset * 2, 1);
    return (clientX) =>
      Math.min(Math.max((clientX - box.left - inset) / width, 0), 1) * total;
  };

const PreviewCard = memo(function PreviewCard({
  runId,
  attempt,
  browser,
  report,
  seconds,
}: {
  runId: string;
  attempt: number;
  browser: BrowserPart | null;
  report: JourneyReport;
  seconds: number;
}) {
  const placed = report.order[stepAt(report, seconds)];
  const page =
    browser !== null && placed?.step.action === 'browse'
      ? pageAt(browser, seconds)
      : undefined;
  const path =
    page?.screenshot == null
      ? undefined
      : `screenshots/${String(page.screenshot)}.png`;
  const settled = useSettled(path);
  // The same query as the replay's own frame, so a moment previewed is
  // already read when the replay reaches it, and the other way round.
  const shot = useBrowserFile(runId, attempt, settled, {
    enabled: settled !== undefined && settled === path,
  });

  return (
    <div className="flex flex-col overflow-hidden rounded-md border border-[var(--color-border-menu)] bg-popover text-popover-foreground shadow-[var(--shadow-popover)]">
      {placed === undefined ? null : page !== undefined ? (
        <div
          className="relative w-full bg-muted"
          style={{
            aspectRatio: `${String(SCREEN.width)} / ${String(SCREEN.height)}`,
          }}
        >
          {path === undefined ? (
            <span className="absolute inset-0 flex items-center justify-center p-2 text-center text-[11px] text-muted-foreground">
              {copy.noScreenshot}
            </span>
          ) : shot.data !== undefined && settled === path ? (
            <PreviewImage blob={shot.data} />
          ) : (
            <Skeleton className="absolute inset-0 rounded-none" />
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-1 px-2.5 py-2">
          <span className="flex items-center gap-1.5 text-[11px] text-[var(--color-icon-secondary)]">
            <span
              className="inline-block size-2 shrink-0 rounded-full"
              style={{ background: SURFACE_COLOURS[placed.step.surface] }}
            />
            {copy.surfaces[placed.step.surface]}
          </span>
          <span className="line-clamp-2 text-xs text-foreground">
            {stepLabel(placed.step, placed.stage)}
          </span>
        </div>
      )}
      <span className="border-t border-[var(--color-border-menu)] px-2.5 py-1 font-mono text-[11px] text-foreground tabular-nums">
        {clock(Math.max(seconds, 0))}
      </span>
    </div>
  );
});

function PreviewImage({ blob }: { blob: Blob }) {
  const image = useRef<HTMLImageElement>(null);
  useBlobSource(image, blob);
  return (
    // A blob read through the API, set by its object URL: next/image cannot
    // load it.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      ref={image}
      alt=""
      className="absolute inset-0 size-full object-cover object-top"
    />
  );
}

// The screenshot under the pointer once the pointer has rested on it.
function useSettled(path: string | undefined) {
  const [settled, setSettled] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (path === settled) return;
    const timer = setTimeout(() => setSettled(path), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [path, settled]);
  return settled;
}
