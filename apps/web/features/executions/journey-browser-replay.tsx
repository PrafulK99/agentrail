'use client';

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { MousePointer2 } from 'lucide-react';
import type { SimulationJourneyStep } from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import {
  Transcript,
  TranscriptCall,
  TranscriptCursor,
  TranscriptNote,
  TranscriptTitleBar,
  TranscriptWindow,
} from '@agentrail/ui/components/transcript';
import { cn } from '@agentrail/ui/lib/utils';
import { useBrowserFile } from '../../api/simulations/queries';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure } from '../../lib/api-error-message';
import { browserCopy as copy } from './copy';
import {
  clickAt,
  cursorAt,
  cursorRestingAt,
  inputsOfStep,
  RIPPLE_SECONDS,
  placedClicks,
  nextShot,
  pageAt,
  SCREEN,
  type BrowserClick,
  type BrowserPart,
  type BrowserPage,
} from './journey-browser';
import type { JourneyReport } from './journey-report';
import { clock, shortAddress } from './journey-view';
import { terminalCommand, typedSoFar } from './player-model';
import { useBlobSource } from './use-blob-source';
import { useReducedMotion } from './use-reduced-motion';
import type { useReplay } from './use-replay';

type Replay = ReturnType<typeof useReplay>;

const shotPath = (page: BrowserPage | undefined) =>
  page?.screenshot == null
    ? undefined
    : `screenshots/${String(page.screenshot)}.png`;

/**
 * The run's browser at the replay's playhead, in a browser window: the
 * page's address in its bar, the frame and the clock. With a video whose
 * start is known, the video itself, read once when the stage opens and
 * played along with the replay; without one, the screenshot of the page
 * shown then, with the next one read ahead and no other. The cursor glides
 * to each click and ripples as it lands. A step off the browser is a
 * terminal window instead, typing out its call, with the browser's last
 * page small in a corner. `children` sit over the frame.
 */
export function BrowserStage({
  runId,
  attempt,
  browser,
  showTerminal,
  report,
  replay,
  children,
}: {
  runId: string;
  attempt: number;
  browser: BrowserPart | null;
  showTerminal: boolean;
  report: JourneyReport;
  replay: Replay;
  children?: ReactNode;
}) {
  const videoStartSeconds = browser?.videoStartSeconds ?? null;
  const synced =
    browser !== null && browser.video && videoStartSeconds !== null;
  const placed = report.order[replay.index];
  const terminal =
    placed !== undefined &&
    (browser === null ||
      (showTerminal &&
        (placed.step.action !== 'browse' || browser.pages.length === 0)));
  const page = browser === null ? undefined : pageAt(browser, replay.playhead);
  // Held here, not in the frame, so a step off the browser and back does
  // not read the video again.
  const video = useBrowserFile(runId, attempt, 'video.mp4', {
    enabled: synced,
    release: true,
  });
  const shot = useBrowserFile(runId, attempt, shotPath(page), {
    enabled: browser !== null && (!synced || terminal),
  });
  useBrowserFile(
    runId,
    attempt,
    browser === null ? undefined : shotPath(nextShot(browser, page)),
    {
      enabled: browser !== null && !synced,
    },
  );
  const clicks = useMemo(
    () => (browser === null ? [] : placedClicks(browser, report)),
    [browser, report],
  );
  const unsynced =
    browser !== null && browser.video && videoStartSeconds === null;
  const overlay = (
    <>
      <span className="absolute top-2 right-2 rounded bg-background/80 px-1.5 py-0.5 font-mono text-[11px] text-foreground">
        {clock(Math.max(replay.playhead, 0))}
      </span>
      {children}
    </>
  );

  if (terminal)
    return (
      <TranscriptWindow className="overflow-hidden rounded-md">
        <TerminalBar step={placed.step} unsynced={unsynced} />
        <div className="relative w-full overflow-hidden" style={SCREEN_RATIO}>
          <TerminalScene
            step={placed.step}
            elapsed={replay.playhead - placed.step.startSeconds}
            length={report.gaps[replay.index] ?? 0}
            typing={replay.playing}
            idle={page}
            idleBlob={shot.data}
          />
          {overlay}
        </div>
      </TranscriptWindow>
    );

  return (
    <div className="overflow-hidden rounded-md border border-[var(--color-border-menu)]">
      <BrowserBar
        address={
          placed === undefined ? '' : (page?.url ?? placed.step.subject ?? '')
        }
        unsynced={unsynced}
      />
      <div
        className="relative w-full overflow-hidden bg-muted"
        style={SCREEN_RATIO}
      >
        {synced ? (
          <VideoFrame
            query={video}
            blob={video.data}
            start={videoStartSeconds}
            replay={replay}
          />
        ) : placed !== undefined ? (
          <ShotFrame query={shot} page={page} />
        ) : null}
        {placed === undefined || browser === null ? null : (
          <>
            <Typing
              browser={browser}
              step={{
                after: stepStart(report, replay.index - 1),
                until: stepEnd(report, replay.index),
              }}
            />
            <Pointer
              clicks={clicks}
              replay={replay}
              until={stepEnd(report, replay.index)}
            />
          </>
        )}
        {overlay}
      </div>
    </div>
  );
}

// When the step before one began, or the step after it: the open ends of
// the run when there is none.
const stepStart = (report: JourneyReport, index: number) =>
  report.order[index]?.step.startSeconds ?? Number.NEGATIVE_INFINITY;
const stepEnd = (report: JourneyReport, index: number) =>
  report.order[index + 1]?.step.startSeconds ?? Number.POSITIVE_INFINITY;

// The terminal window's bar: its buttons and what the step used, and
// whether the video could be lined up, at the browser bar's height.
function TerminalBar({
  step,
  unsynced,
}: {
  step: SimulationJourneyStep;
  unsynced: boolean;
}) {
  return (
    <div className="relative">
      <TranscriptTitleBar>
        {cardTitle(step)} · {copy.surfaces[step.surface]}
      </TranscriptTitleBar>
      {unsynced ? (
        <Badge
          variant="warning"
          className="absolute top-1/2 right-3 -translate-y-1/2 font-sans"
        >
          {copy.notSynced}
        </Badge>
      ) : null}
    </div>
  );
}

const SCREEN_RATIO = {
  aspectRatio: `${String(SCREEN.width)} / ${String(SCREEN.height)}`,
};

// A window's three buttons, drawn as a desktop draws them.
function WindowDots() {
  return (
    <span
      aria-hidden="true"
      className="flex shrink-0 gap-1.5 text-sm leading-none"
    >
      <span className="text-terminal-close">●</span>
      <span className="text-terminal-minimize">●</span>
      <span className="text-terminal-zoom">●</span>
    </span>
  );
}

// The browser window's bar: its buttons, the page's address, and whether
// the video could be lined up.
function BrowserBar({
  address,
  unsynced,
}: {
  address: string;
  unsynced: boolean;
}) {
  return (
    <div className="flex h-9 items-center gap-3 border-b border-[var(--color-border-menu)] bg-terminal-bar px-3 text-xs">
      <WindowDots />
      <span className="flex h-6 min-w-0 flex-1 items-center rounded bg-[var(--color-bg-canvas)] px-2.5 font-mono text-foreground">
        <span className="truncate">{address}</span>
      </span>
      {unsynced ? (
        <Badge variant="warning" className="shrink-0">
          {copy.notSynced}
        </Badge>
      ) : null}
    </div>
  );
}

function VideoFrame({
  query,
  blob,
  start,
  replay,
}: {
  query: ReturnType<typeof useBrowserFile>;
  blob: Blob | undefined;
  start: number;
  replay: Replay;
}) {
  const element = useRef<HTMLVideoElement>(null);
  const reduced = useReducedMotion();
  useBlobSource(element, blob);
  const target = Math.max(replay.playhead - start, 0);

  // The video plays along with the timeline at its speed, and is moved only
  // when it has drifted from the playhead: a step chosen, the scrubber, a
  // replay that jumps from step to step under reduced motion.
  useEffect(() => {
    const video = element.current;
    if (video === null) return;
    if (Math.abs(video.currentTime - target) > 0.3) video.currentTime = target;
  }, [target, blob]);

  useEffect(() => {
    const video = element.current;
    if (video === null) return;
    video.playbackRate = replay.speed;
    if (!replay.playing || reduced) {
      video.pause();
      return;
    }
    video.play().catch((error: unknown) => {
      // A pause before playback began interrupts it: nothing failed.
      if (!(error instanceof DOMException && error.name === 'AbortError'))
        throw error;
    });
  }, [replay.playing, replay.speed, blob, reduced]);

  if (query.isError)
    return (
      <div className="absolute inset-0 flex items-center justify-center p-4">
        <RequestError
          error={query.error}
          message={readFailure(query.error, copy.videoUnavailable)}
          retry={() => void query.refetch()}
        />
      </div>
    );
  if (blob === undefined)
    return (
      <div role="status" className="absolute inset-0">
        <span className="sr-only">{copy.loading}</span>
        <Skeleton aria-hidden="true" className="size-full rounded-none" />
      </div>
    );
  return (
    <video
      ref={element}
      muted
      playsInline
      preload="auto"
      className="absolute inset-0 size-full object-contain"
    />
  );
}

function ShotFrame({
  query,
  page,
}: {
  query: ReturnType<typeof useBrowserFile>;
  page: BrowserPage | undefined;
}) {
  if (page === undefined || page.screenshot === null)
    return (
      <p className="absolute inset-0 flex items-center justify-center p-4 text-[13px] text-muted-foreground">
        {page === undefined ? copy.noFrame : copy.noScreenshot}
      </p>
    );
  if (query.isError)
    return (
      <div className="absolute inset-0 flex items-center justify-center p-4">
        <RequestError
          error={query.error}
          message={readFailure(query.error, copy.frameUnavailable)}
          retry={() => void query.refetch()}
        />
      </div>
    );
  if (query.data === undefined)
    return (
      <div role="status" className="absolute inset-0">
        <span className="sr-only">{copy.loading}</span>
        <Skeleton aria-hidden="true" className="size-full rounded-none" />
      </div>
    );
  return <Crossfade blob={query.data} alt={shortAddress(page.url)} />;
}

interface Frame {
  id: number;
  blob: Blob;
}

// The screenshot shown fades in over the one before it, which leaves the
// page once the fade ends: two images at most. Under reduced motion the one
// before is hidden at once and the new one appears without a fade.
function Crossfade({ blob, alt }: { blob: Blob; alt: string }) {
  const [frames, setFrames] = useState<{
    current: Frame;
    previous: Frame | null;
  }>(() => ({ current: { id: 0, blob }, previous: null }));
  if (frames.current.blob !== blob)
    setFrames({
      current: { id: frames.current.id + 1, blob },
      previous: frames.current,
    });
  return (
    <>
      {frames.previous === null ? null : (
        <Shot
          key={frames.previous.id}
          blob={frames.previous.blob}
          alt=""
          fit="contain"
          className="motion-reduce:hidden"
        />
      )}
      <Shot
        key={frames.current.id}
        blob={frames.current.blob}
        alt={alt}
        fit="contain"
        className={
          frames.previous === null
            ? undefined
            : 'motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-[var(--motion-menu-in)] motion-safe:ease-out'
        }
        onAnimationEnd={() =>
          setFrames((now) => ({ current: now.current, previous: null }))
        }
      />
    </>
  );
}

// A screenshot read as a blob; `cover` fills a corner, `contain` the screen.
function Shot({
  blob,
  alt,
  fit,
  className,
  onAnimationEnd,
}: {
  blob: Blob;
  alt: string;
  fit: 'contain' | 'cover';
  className?: string | undefined;
  onAnimationEnd?: () => void;
}) {
  const image = useRef<HTMLImageElement>(null);
  useBlobSource(image, blob);
  return (
    // A blob read through the API, set by its object URL: next/image cannot
    // load it.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      ref={image}
      alt={alt}
      onAnimationEnd={onAnimationEnd}
      className={cn(
        'absolute inset-0 size-full',
        fit === 'contain' ? 'object-contain' : 'object-cover',
        className,
      )}
    />
  );
}

// The typing of the step shown: a badge saying how many characters, never
// what they were, since the field may have held a secret. It mounts with its
// step, so it pulses once as the replay reaches the step, then stays for it;
// under reduced motion it only appears.
function Typing({
  browser,
  step,
}: {
  browser: BrowserPart;
  step: { readonly after: number; readonly until: number };
}) {
  return (
    <>
      {inputsOfStep(browser, step).map((input) =>
        input.kind === 'type' ? (
          <Badge
            key={`type:${String(input.seconds)}`}
            variant="neutral"
            className="absolute bottom-3 left-3 motion-safe:animate-in motion-safe:zoom-in-125 motion-safe:duration-300 motion-safe:ease-out"
          >
            {copy.typed(input.characters)}
          </Badge>
        ) : null,
      )}
    </>
  );
}

// A point the recorder captured, on the screen it captured; a point logged
// just outside it stays on its edge.
const onScreen = (x: number, y: number) => ({
  left: `${String((Math.min(Math.max(x, 0), SCREEN.width) / SCREEN.width) * 100)}%`,
  top: `${String((Math.min(Math.max(y, 0), SCREEN.height) / SCREEN.height) * 100)}%`,
});

// The cursor where the browser's clicks put it, moved by the playhead on
// every frame, and a ring rippling out from each click as playing reaches
// it; a seek while paused only moves the cursor. Under reduced motion the
// playhead sits at each step's start, so the cursor rests where the step's
// clicks left it (`until` is the next step's start) and no ring ripples.
function Pointer({
  clicks,
  replay,
  until,
}: {
  clicks: readonly BrowserClick[];
  replay: Replay;
  until: number;
}) {
  const { playhead, playing, speed } = replay;
  const reduced = useReducedMotion();
  const at = reduced
    ? cursorRestingAt(clicks, until)
    : cursorAt(clicks, playhead);
  const click =
    playing && !reduced
      ? clickAt(clicks, playhead, RIPPLE_SECONDS * speed)
      : undefined;
  return (
    <>
      {click === undefined ? null : (
        <span
          key={`click:${String(clicks.indexOf(click))}`}
          aria-hidden="true"
          className="pointer-events-none absolute size-10 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--color-bg-accent)] bg-[var(--color-bg-accent)]/20 motion-safe:animate-ping motion-reduce:hidden"
          style={{
            ...onScreen(click.x, click.y),
            animationIterationCount: 1,
            animationFillMode: 'forwards',
          }}
        />
      )}
      {at === null ? null : (
        <MousePointer2
          aria-hidden="true"
          className="pointer-events-none absolute size-5 -translate-x-[3px] -translate-y-[3px] fill-[var(--color-text-primary)] stroke-[var(--color-bg-canvas)] drop-shadow-sm"
          style={onScreen(at.x, at.y)}
        />
      )}
    </>
  );
}

/** What kind of thing an off-browser step used, as its card is titled. */
function cardTitle(step: SimulationJourneyStep): string {
  if (step.action === 'final_answer' || step.action === 'message')
    return copy.cards.answer;
  if (step.action === 'web_search') return copy.cards.search;
  if (step.action === 'mcp_call') return copy.cards.mcp;
  if (step.action === 'web_fetch')
    return /\.md(?:$|[?#])/i.test(
      step.web?.kind === 'page' ? step.web.url : step.input,
    )
      ? copy.cards.markdown
      : copy.cards.fetch;
  if (step.action === 'edit_files') return copy.cards.file;
  if (step.surface === 'api') return copy.cards.api;
  if (step.tool !== null && /ask|question/i.test(step.tool))
    return copy.cards.question;
  if (step.tool !== null && /^(?:bash|shell)$/i.test(step.tool))
    return copy.cards.shell;
  return copy.cards.step;
}

// A step off the browser as its terminal showed it, on the replay's clock:
// while playing, the call (`terminalCommand`) is typed out over the step's
// first moments, then its outcome and how far into the step the playhead
// is. Paused, stepped to, or under reduced motion, the call shows whole.
function TerminalScene({
  step,
  elapsed,
  length,
  typing,
  idle,
  idleBlob,
}: {
  step: SimulationJourneyStep;
  elapsed: number;
  length: number;
  typing: boolean;
  idle: BrowserPage | undefined;
  idleBlob: Blob | undefined;
}) {
  const reduced = useReducedMotion();
  const { command, target } = terminalCommand(step);
  const shown =
    command !== null && typing && !reduced
      ? typedSoFar(command, elapsed, length)
      : command;
  // A search or fetch whose words or address could not be read shows no
  // call, only how it went.
  const done = shown === command;
  const status = step.failed ? copy.failed : copy.ok;
  return (
    <div className="absolute inset-0 flex flex-col">
      <Transcript aria-label={cardTitle(step)} className="pr-16">
        {shown === null ? null : (
          <TranscriptCall
            tool={step.tool ?? cardTitle(step)}
            input={shown}
            state={done ? (step.failed ? 'failed' : 'succeeded') : 'pending'}
            stateLabel={done ? status : copy.running}
          />
        )}
        {done ? (
          <TranscriptNote tone={step.failed ? 'danger' : 'muted'}>
            {[target, status, clock(Math.min(Math.max(elapsed, 0), length))]
              .filter((part) => part !== null)
              .join(' · ')}
          </TranscriptNote>
        ) : null}
        <TranscriptCursor />
      </Transcript>
      {idle === undefined ? null : (
        <div className="absolute right-3 bottom-3 flex w-40 flex-col overflow-hidden rounded border bg-[var(--color-bg-canvas)] opacity-80">
          <div className="relative w-full bg-muted" style={SCREEN_RATIO}>
            {idleBlob === undefined ? null : (
              <Shot blob={idleBlob} alt="" fit="cover" />
            )}
          </div>
          <span className="truncate px-1.5 py-1 font-sans text-[10px] text-muted-foreground">
            {copy.idle(shortAddress(idle.url))}
          </span>
        </div>
      )}
    </div>
  );
}
