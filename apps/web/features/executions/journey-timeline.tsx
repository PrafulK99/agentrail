'use client';

import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  type LucideIcon,
} from 'lucide-react';
import type {
  SimulationJourneyAction,
  SimulationJourneyStage,
} from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { Button } from '@agentrail/ui/components/button';
import { CopyButton } from '@agentrail/ui/components/copy-button';
import {
  SegmentedControl,
  SegmentedControlItem,
} from '@agentrail/ui/components/segmented-control';
import { cn } from '@agentrail/ui/lib/utils';
import { routes } from '../../lib/routes';
import { journeyCopy as copy } from './copy';
import { secondsLabel } from './format';
import {
  browserPart,
  stepScreenshot,
  type BrowserPart,
} from './journey-browser';
import { PageShot } from './journey-page-shot';
import type { JourneyReport } from './journey-report';
import { linearSeconds, ScrubPreview } from './journey-scrub-preview';
import { ACTION_ICONS } from './journey-style';
import { clock, shortAddress, stepLabel, type Journey } from './journey-view';
import { REPLAY_SPEEDS, type useReplay } from './use-replay';

// The first axis step that marks the run at most eight times.
const AXIS_STEPS = [15, 30, 60, 120, 300, 600, 900, 1800, 3600];
const AXIS_MARKS = 8;

/**
 * The attempt on one clock: each step
 * is a bar on the run's time, and the selected step opens beside it.
 */
export function JourneyTimeline({
  runId,
  journey,
  report,
  replay,
  hovered,
  onHover,
  onOpenLog,
}: {
  runId: string;
  journey: Journey;
  report: JourneyReport;
  replay: ReturnType<typeof useReplay>;
  hovered: readonly number[] | null;
  onHover: (steps: readonly number[] | null) => void;
  onOpenLog: () => void;
}) {
  const total = report.seconds > 0 ? report.seconds : 1;
  const share = (seconds: number) => (seconds / total) * 100;
  const axis = AXIS_STEPS.find((one) => total / one <= AXIS_MARKS) ?? 3600;
  const ticks = useMemo(
    () =>
      Array.from(
        { length: Math.floor(report.seconds / axis) + 1 },
        (_, n) => n * axis,
      ),
    [report.seconds, axis],
  );
  const phases = journey.stages.filter((stage) => stage.state === 'reached');
  const browser = browserPart(journey.browser);
  // Each row's own figures, worked out once: the playhead only marks which
  // row is selected, so a playing replay re-renders that row alone
  // (measured: every row re-rendered on each animation frame before).
  const rows = useMemo(() => {
    const whole = report.seconds > 0 ? report.seconds : 1;
    const shareOf = (seconds: number) => (seconds / whole) * 100;
    const step = AXIS_STEPS.find((one) => whole / one <= AXIS_MARKS) ?? 3600;
    const tickShares = Array.from(
      { length: Math.floor(report.seconds / step) + 1 },
      (_, n) => shareOf(n * step),
    );
    const returnedAt = new Map(
      report.returns.flatMap((entry) => {
        const first = entry.steps[0];
        return first === undefined || entry.after === null
          ? []
          : [[first, entry.after] as const];
      }),
    );
    return report.order.map(({ step: placed, stage }, index) => {
      const gap = report.gaps[index] ?? 0;
      return {
        key: `${String(placed.seq)}:${placed.input}`,
        label: stepLabel(placed, stage),
        duration: secondsLabel(gap),
        start: shareOf(placed.startSeconds),
        end: Math.min(
          shareOf(placed.startSeconds) + Math.max(shareOf(gap), 0),
          100,
        ),
        ticks: tickShares,
        tone: barTone(placed.action, placed.failed),
        icon: ACTION_ICONS[placed.action],
        returned: returnedAt.get(index),
        screenshot: stepScreenshot(placed, browser, placed.startSeconds + gap),
      };
    });
  }, [report, browser]);
  const placed = report.order[replay.index];
  const played = Math.min(share(replay.playhead), 100);
  // A dragged scrubber and a running replay already move every frame.
  // Easing those would leave the line behind the clock.
  const [scrubbing, setScrubbing] = useState(false);
  const glide = !replay.playing && !scrubbing;

  useEffect(() => {
    if (!scrubbing) return;
    const stop = () => setScrubbing(false);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
    return () => {
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
    };
  }, [scrubbing]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      )
        return;
      if (typing(event.target)) return;
      if (event.key === 'j' || event.key === 'J') replay.step(1);
      if (event.key === 'k' || event.key === 'K') replay.step(-1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [replay.step]);

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <p className="shrink-0 text-sm font-semibold text-foreground">
          {copy.stepsIn(report.order.length, secondsLabel(report.seconds))}
        </p>
        {phases.map((stage, index) => (
          <span
            key={stage.stage}
            className="flex shrink-0 items-center gap-2 whitespace-nowrap"
          >
            {index > 0 ? (
              <ArrowRight
                aria-hidden="true"
                className="size-3 text-[var(--color-icon-secondary)]"
              />
            ) : null}
            <span className="text-[13px] text-muted-foreground">
              {copy.shortStages[stage.stage]}
            </span>
          </span>
        ))}
      </div>
      <ul className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 text-xs text-muted-foreground">
        <Legend tone="thinking" label={copy.legend.thinking} />
        <Legend tone="tool" label={copy.legend.tool} />
        <Legend tone="expected" label={copy.legend.expected} />
        <Legend tone="failed" label={copy.legend.failed} />
      </ul>
      <div className="flex min-w-0 flex-col items-start gap-6 xl:flex-row">
        <div className="flex w-full min-w-0 flex-1 flex-col gap-3">
          <div className="relative overflow-hidden rounded-md border border-[var(--color-border-menu)] bg-card">
            <div className="grid grid-cols-[14.5rem_minmax(0,1fr)] pb-2">
              <div />
              <div className="relative h-8">
                {ticks.map((tick) => (
                  <span
                    key={tick}
                    className="absolute top-2.5 text-[11px] leading-none whitespace-nowrap text-muted-foreground"
                    style={tickLabel(share(tick))}
                  >
                    {clock(tick)}
                  </span>
                ))}
                {report.seconds - (ticks.at(-1) ?? 0) > axis * 0.4 ? (
                  <span className="absolute top-2.5 right-3 text-[11px] leading-none whitespace-nowrap text-muted-foreground">
                    {clock(report.seconds)}
                  </span>
                ) : null}
              </div>
              {rows.map(({ key, ...row }, index) => (
                <TimelineRow
                  key={key}
                  {...row}
                  runId={runId}
                  attempt={journey.attempt}
                  index={index}
                  selected={index === replay.index}
                  lit={hovered?.includes(index) ?? false}
                  onSelect={replay.select}
                  onHover={onHover}
                />
              ))}
            </div>
            <div
              aria-hidden="true"
              className={cn(
                'pointer-events-none absolute inset-y-0 z-10 w-2.5',
                glide && GLIDE,
              )}
              style={{
                left: `calc(14.5rem + (100% - 14.5rem) * ${String(played / 100)} - 5px)`,
              }}
            >
              <span className="absolute top-6 left-1/2 size-2.5 -translate-x-1/2 rounded-full bg-[var(--color-text-primary)]" />
              <span className="absolute top-8 bottom-2 left-1/2 w-0.5 -translate-x-1/2 bg-[var(--color-text-primary)]" />
            </div>
          </div>
          <div className="mt-1 flex items-center gap-5">
            <div className="flex shrink-0 items-center gap-2">
              <SegmentedControl
                aria-label={copy.replayBar.speed}
                value={String(replay.speed)}
                onValueChange={(value) => {
                  const speed = REPLAY_SPEEDS.find(
                    (one) => String(one) === value,
                  );
                  if (speed !== undefined) replay.setSpeed(speed);
                }}
              >
                {REPLAY_SPEEDS.map((speed) => (
                  <SegmentedControlItem key={speed} value={String(speed)}>
                    {copy.replayBar.speedOf(speed)}
                  </SegmentedControlItem>
                ))}
              </SegmentedControl>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={report.order.length === 0}
                onClick={replay.playing ? replay.pause : replay.play}
              >
                {replay.playing ? (
                  <Pause aria-hidden="true" />
                ) : (
                  <Play aria-hidden="true" />
                )}
                {replay.playing ? copy.pause : copy.replay}
              </Button>
            </div>
            <ScrubPreview
              runId={runId}
              attempt={journey.attempt}
              browser={browser}
              report={report}
              secondsAt={linearSeconds(report.seconds, 6)}
              className="relative h-3 min-w-0 flex-1"
            >
              <div className="absolute inset-x-1.5 top-1/2 h-1.5 -translate-y-1/2 rounded-[3px] bg-[var(--color-border-subtle)]" />
              <div
                className={cn(
                  'absolute top-1/2 left-1.5 h-1.5 -translate-y-1/2 rounded-[3px] bg-[var(--color-text-primary)]',
                  glide && GLIDE,
                )}
                style={{
                  width: `calc((100% - 12px) * ${String(played / 100)})`,
                }}
              />
              <div
                className={cn(
                  'absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--color-text-primary)]',
                  glide && GLIDE,
                )}
                style={{
                  left: `calc(6px + (100% - 12px) * ${String(played / 100)})`,
                }}
              />
              <label className="sr-only" htmlFor="journey-scrubber">
                {copy.scrubber}
              </label>
              <input
                id="journey-scrubber"
                type="range"
                min={0}
                max={report.seconds}
                step={0.1}
                value={Math.min(replay.playhead, report.seconds)}
                onPointerDown={() => setScrubbing(true)}
                onChange={(event) =>
                  replay.seek(Number(event.currentTarget.value))
                }
                className="absolute inset-y-0 right-1.5 left-1.5 cursor-pointer opacity-0"
              />
            </ScrubPreview>
            <span className="shrink-0 font-mono text-xs text-[var(--color-text-muted-strong)] tabular-nums">
              {clock(replay.playhead)} / {clock(report.seconds)}
            </span>
          </div>
          {journey.networkRecorded === null ? (
            <p className="text-[13px] text-muted-foreground">
              {copy.noNetworkRecord}
            </p>
          ) : null}
        </div>
        {placed ? (
          <StepDetail
            runId={runId}
            attempt={journey.attempt}
            browser={browser}
            report={report}
            index={replay.index}
            total={total}
            onOpenLog={onOpenLog}
            onStep={replay.step}
          />
        ) : null}
      </div>
    </div>
  );
}

function StepDetail({
  runId,
  attempt,
  browser,
  report,
  index,
  total,
  onOpenLog,
  onStep,
}: {
  runId: string;
  attempt: number;
  browser: BrowserPart | null;
  report: JourneyReport;
  index: number;
  total: number;
  onOpenLog: () => void;
  onStep: (delta: -1 | 1) => void;
}) {
  const placed = report.order[index];
  if (placed === undefined) return null;
  const { step, stage } = placed;
  const gap = report.gaps[index] ?? 0;
  const page = step.web?.kind === 'page' ? step.web : null;
  // The page at this step, for a browser step; read for the selected one only.
  const screenshot = stepScreenshot(step, browser, step.startSeconds + gap);
  const words = copy.detail;
  return (
    <section
      aria-labelledby="journey-step"
      className="flex w-full shrink-0 flex-col overflow-hidden rounded-md border border-[var(--color-border-button)] bg-card xl:w-[380px]"
    >
      <div
        key={index}
        className="flex flex-1 flex-col gap-4 p-5 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-[var(--motion-disclosure)] motion-safe:ease-out motion-reduce:animate-none"
      >
        <Badge variant={step.failed ? 'error' : 'success'} className="h-[22px]">
          <span
            aria-hidden="true"
            className="size-1.5 rounded-full bg-current"
          />
          {step.failed ? copy.legend.failed : words.done}
        </Badge>
        <div className="flex flex-col gap-1">
          <h3
            id="journey-step"
            className="text-lg font-semibold text-foreground"
          >
            {stepLabel(step, stage)}
          </h3>
          <p className="flex items-center gap-1.5 text-[13px] text-muted-foreground">
            <span>{words.stepOf(index + 1, report.order.length)}</span>
            <span
              aria-hidden="true"
              className="size-[3px] rounded-full bg-current"
            />
            <span>{copy.shortStages[stage]}</span>
          </p>
        </div>
        <dl className="flex flex-col gap-2.5 text-[13px]">
          <Fact label={words.started}>{`+${clock(step.startSeconds)}`}</Fact>
          <Fact label={words.took}>{secondsLabel(gap)}</Fact>
          <Fact label={words.share}>
            {words.shareOf(Math.round((gap / total) * 100))}
          </Fact>
        </dl>
        {page && screenshot !== null ? (
          <PageShot
            key={screenshot}
            runId={runId}
            attempt={attempt}
            screenshot={screenshot}
            alt={words.pageAt(shortAddress(page.url))}
            className="w-full border border-[var(--color-border-menu)]"
          />
        ) : null}
        {page ? (
          <div className="flex flex-col gap-2">
            <p className="text-[13px] font-semibold text-foreground">
              {words.url}
            </p>
            <div className="flex items-center gap-2 rounded bg-[var(--color-bg-disabled)] px-3 py-2.5">
              <p className="min-w-0 flex-1 truncate font-mono text-xs text-[var(--color-text-label)]">
                {page.url}
              </p>
              <CopyButton
                value={page.url}
                labels={words.copyUrl}
                className="size-5"
              />
            </div>
          </div>
        ) : null}
      </div>
      <div className="flex items-center gap-2 border-t border-[var(--color-border-subtle)] px-5 py-4">
        <Button
          type="button"
          size="icon"
          variant="outline"
          aria-label={words.previous}
          disabled={index === 0}
          onClick={() => onStep(-1)}
        >
          <ChevronLeft aria-hidden="true" />
        </Button>
        <Button
          type="button"
          size="icon"
          variant="outline"
          aria-label={words.next}
          disabled={index >= report.order.length - 1}
          onClick={() => onStep(1)}
        >
          <ChevronRight aria-hidden="true" />
        </Button>
        <span className="text-xs text-muted-foreground">{words.keys}</span>
        <Button asChild variant="primary" className="ml-auto h-9">
          <Link
            href={routes.executionStep(runId, step.seq, attempt)}
            scroll={false}
            aria-label={copy.openInLog(step.seq)}
            onClick={onOpenLog}
          >
            <ArrowRight aria-hidden="true" />
            {words.openLog}
          </Link>
        </Button>
      </div>
    </section>
  );
}

function Fact({ label, children }: { label: string; children: string }) {
  return (
    <div className="flex items-center gap-3">
      <dt className="w-[72px] shrink-0 text-muted-foreground">{label}</dt>
      <dd className="text-foreground">{children}</dd>
    </div>
  );
}

type BarTone = keyof typeof BAR;

function Legend({ tone, label }: { tone: BarTone; label: string }) {
  return (
    <li className="flex items-center gap-1.5">
      <span
        aria-hidden="true"
        className={cn('size-2.5 rounded-[2px]', BAR[tone])}
      />
      {label}
    </li>
  );
}

// Solid bars in the previous border hue, mixed toward white so a filled
// bar stays that color without the weight of the full ink.
const BAR = {
  thinking:
    'bg-[color-mix(in_srgb,var(--tone-mention-ink)_45%,white)] dark:bg-[var(--tone-mention-ink)]',
  tool: 'bg-[color-mix(in_srgb,var(--tone-info-ink)_45%,white)] dark:bg-[var(--tone-info-ink)]',
  expected:
    'bg-[color-mix(in_srgb,var(--tone-warning-ink)_45%,white)] dark:bg-[var(--tone-warning-ink)]',
  failed:
    'bg-[color-mix(in_srgb,var(--color-bg-danger-solid)_45%,white)] dark:bg-[var(--color-bg-danger-solid)]',
} as const;

function barTone(action: SimulationJourneyAction, failed: boolean): BarTone {
  if (failed) return 'failed';
  if (action === 'message' || action === 'final_answer') return 'thinking';
  return 'tool';
}

function tickLabel(percent: number) {
  if (percent > 92) return { right: 0 };
  return { left: `${String(percent)}%` };
}

// Same duration as the rest of the app's small motions.
const GLIDE =
  'motion-safe:transition-[left,width] motion-safe:duration-[var(--motion-disclosure)] motion-safe:ease-out motion-reduce:transition-none';

const BAR_MIN = 8;
const LABEL_GAP = 14;
// A browser row's page thumbnail: its width (the screen's 1280 by 800 at
// 32 px high) and its space from the row's duration.
const THUMB_WIDTH = 51;
const THUMB_GAP = 8;

// A step's row. Pointing at it or focusing it lights the same step on the
// Browser card's strip and flight path; it is drawn again only when its own
// state changes, not on every frame of a replay or every hover elsewhere.
const TimelineRow = memo(function TimelineRow({
  runId,
  attempt,
  index,
  label,
  duration,
  start,
  end,
  ticks,
  selected,
  lit,
  tone,
  icon: Icon,
  returned,
  screenshot,
  onSelect,
  onHover,
}: {
  runId: string;
  attempt: number;
  index: number;
  label: string;
  duration: string;
  start: number;
  end: number;
  ticks: number[];
  selected: boolean;
  lit: boolean;
  tone: BarTone;
  icon: LucideIcon;
  returned: SimulationJourneyStage | undefined;
  screenshot: number | null;
  onSelect: (index: number) => void;
  onHover: (steps: readonly number[] | null) => void;
}) {
  const trackRef = useRef<HTMLSpanElement>(null);
  const labelRef = useRef<HTMLSpanElement>(null);
  const [placed, setPlaced] = useState<{
    barLeft: number;
    barWidth: number;
    labelLeft: number;
    thumbLeft: number;
  } | null>(null);

  useLayoutEffect(() => {
    const track = trackRef.current;
    const text = labelRef.current;
    if (!track || !text) return;
    const measure = () => {
      const width = track.clientWidth;
      const textWidth = text.offsetWidth;
      const startPx = (start / 100) * width;
      const endPx = (end / 100) * width;
      const barLeft = Math.round(
        Math.min(startPx, Math.max(0, width - BAR_MIN)),
      );
      const barRight = Math.round(
        Math.min(width, Math.max(endPx, barLeft + BAR_MIN)),
      );
      const after = barRight + LABEL_GAP;
      const before = barLeft - LABEL_GAP - textWidth;
      const labelAfter = after + textWidth <= width;
      const labelLeft = Math.round(
        labelAfter
          ? after
          : before >= 0
            ? before
            : Math.max(0, width - textWidth),
      );
      // A browser row's thumbnail sits beyond its duration, on the side
      // the duration took, so it never covers the bar.
      const thumbLeft = Math.round(
        labelAfter
          ? Math.min(labelLeft + textWidth + THUMB_GAP, width - THUMB_WIDTH)
          : Math.max(0, labelLeft - THUMB_GAP - THUMB_WIDTH),
      );
      const next = {
        barLeft,
        barWidth: barRight - barLeft,
        labelLeft,
        thumbLeft,
      };
      setPlaced((current) =>
        current &&
        current.barLeft === next.barLeft &&
        current.barWidth === next.barWidth &&
        current.labelLeft === next.labelLeft &&
        current.thumbLeft === next.thumbLeft
          ? current
          : next,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(track);
    return () => observer.disconnect();
  }, [start, end, duration]);

  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={() => onSelect(index)}
      onPointerEnter={() => onHover([index])}
      onPointerLeave={() => onHover(null)}
      onFocus={() => onHover([index])}
      onBlur={() => onHover(null)}
      className={cn(
        'col-span-2 grid grid-cols-subgrid items-center text-left motion-safe:transition-colors motion-safe:duration-[var(--motion-disclosure)] motion-safe:ease-out motion-reduce:transition-none',
        selected
          ? 'bg-[var(--color-bg-highlight)]'
          : lit && 'bg-[var(--color-bg-subtle)]',
      )}
    >
      <span className="flex min-w-0 items-center gap-2.5 px-3">
        <span className="flex size-[22px] shrink-0 items-center justify-center rounded border border-[var(--color-border-button)] bg-card text-[var(--color-icon-secondary)]">
          <Icon aria-hidden="true" className="size-3" />
        </span>
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-[13px] text-foreground">{label}</span>
          {returned ? (
            <span className="truncate text-xs text-muted-foreground">
              {copy.inspector.backAfter(copy.shortStages[returned])}
            </span>
          ) : null}
        </span>
      </span>
      <span ref={trackRef} className="relative h-11">
        {ticks.map((tick) => (
          <span
            key={tick}
            aria-hidden="true"
            className="absolute inset-y-0 w-px bg-[var(--color-border-subtle)]"
            style={{ left: `${String(tick)}%` }}
          />
        ))}
        <span
          aria-hidden="true"
          className={cn(
            'absolute top-1/2 h-3.5 -translate-y-1/2 rounded-[3px]',
            BAR[tone],
          )}
          style={
            placed
              ? { left: placed.barLeft, width: placed.barWidth }
              : {
                  left: `${String(start)}%`,
                  width: `${String(Math.max(end - start, 0))}%`,
                }
          }
        />
        <span
          ref={labelRef}
          className="absolute top-1/2 -translate-y-1/2 font-mono text-xs whitespace-nowrap text-muted-foreground"
          style={{ left: placed ? placed.labelLeft : -9999 }}
        >
          {duration}
        </span>
        {screenshot === null || placed === null ? null : (
          <PageShot
            runId={runId}
            attempt={attempt}
            screenshot={screenshot}
            alt=""
            inView
            className="absolute top-1/2 -translate-y-1/2 border border-[var(--color-border-menu)]"
            style={{ left: placed.thumbLeft, width: THUMB_WIDTH }}
          />
        )}
      </span>
    </button>
  );
});

function typing(target: EventTarget | null) {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.tagName === 'SELECT')
  );
}
