import type {
  SimulationJourneyStep,
  SimulationNetworkRow,
} from '@agentrail/contracts';
import {
  CURSOR_TRAVEL_SECONDS,
  placedClicks,
  type BrowserPart,
} from './journey-browser';
import type { JourneyReport } from './journey-report';

/**
 * The shortest wait between one step's start and the next one's that the
 * player calls the agent idle. Shorter waits are the agent working.
 */
const IDLE_GAP_SECONDS = 5;

/**
 * Seconds left of the idle gap the playhead is in, or null outside one. A
 * gap runs from a step's start to the next step's start; the last step has
 * none, since nothing follows it.
 */
export function idleLeft(report: JourneyReport, playhead: number) {
  const next = report.order.findIndex(
    ({ step }) => step.startSeconds > playhead,
  );
  if (next <= 0) return null;
  const from = report.order[next - 1]?.step.startSeconds;
  const until = report.order[next]?.step.startSeconds;
  if (from === undefined || until === undefined) return null;
  if (until - from < IDLE_GAP_SECONDS) return null;
  return until - playhead;
}

/**
 * The shortest stretch with nothing happening — no step starting, no page
 * loading, no click or typing — that Skip idle jumps over.
 */
const SKIP_GAP_SECONDS = 3;

/** Skip idle lands this long before the next thing happens, so it is seen arriving. */
const SKIP_LEAD_SECONDS = 0.5;

/** A jump shorter than this is not worth announcing, so it is not made. */
const SKIP_MIN_SECONDS = 1;

/** What Skip idle reads of a recording. */
export interface ReplayActivity {
  /**
   * Every moment something happened, in order, from the start to the end:
   * each step's start, each page the browser loaded, each typing, each click
   * as the replay shows it (`placedClicks`) and the moment the cursor sets
   * off for it, and the end.
   */
  readonly moments: readonly number[];
  /** Each click as the replay shows it, whose ripple is not to be skipped. */
  readonly clicks: readonly number[];
}

export function replayActivity(
  report: JourneyReport,
  browser: BrowserPart | null,
): ReplayActivity {
  const clicks = (browser === null ? [] : placedClicks(browser, report)).map(
    (click) => click.seconds,
  );
  const times = [
    ...report.order.map(({ step }) => step.startSeconds),
    ...(browser?.pages.map((page) => page.seconds) ?? []),
    ...(browser?.inputs.flatMap((input) =>
      input.kind === 'type' ? [input.seconds] : [],
    ) ?? []),
    ...clicks.flatMap((click) => [click - CURSOR_TRAVEL_SECONDS, click]),
    report.seconds,
  ];
  return {
    moments: [...new Set(times)]
      .filter((time) => time >= 0 && time <= report.seconds)
      .sort((one, other) => one - other),
    clicks,
  };
}

/**
 * Where Skip idle moves the playhead to: just before the next moment
 * something happens, when the playhead is in a stretch longer than
 * `SKIP_GAP_SECONDS` with nothing in it and the jump saves at least
 * `SKIP_MIN_SECONDS`; null anywhere else, and while a click's ripple is
 * still running (`ripple` seconds of the run after it lands). Never past
 * `end`.
 */
export function idleSkip(
  activity: ReplayActivity,
  playhead: number,
  end: number,
  ripple: number,
) {
  const { moments } = activity;
  if (
    activity.clicks.some(
      (click) => click <= playhead && playhead - click < ripple,
    )
  )
    return null;
  const next = moments.findIndex((time) => time > playhead);
  if (next <= 0) return null;
  const from = moments[next - 1];
  const until = moments[next];
  if (from === undefined || until === undefined) return null;
  if (until - from <= SKIP_GAP_SECONDS) return null;
  const target = Math.min(until - SKIP_LEAD_SECONDS, end);
  return target - playhead >= SKIP_MIN_SECONDS ? target : null;
}

/**
 * Whether a search's words are really a call's arguments: a JSON object.
 * Words that only contain braces, `{name}`, are words.
 */
function isArgumentsObject(text: string) {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{')) return false;
  try {
    // Text starting with `{` that parses is an object.
    JSON.parse(trimmed);
    return true;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return false;
  }
}

/** An address a terminal can show: a web page's, written out http(s)://. */
function webAddress(url: string) {
  return /^https?:\/\//i.test(url) && URL.canParse(url) ? url : null;
}

/**
 * What a terminal scene shows of a step off the browser. A search shows its
 * words, and a fetched page its address, never the call's other arguments:
 * a search or fetch whose words or address could not be read (none, words
 * that are an arguments object, an address that is no web address) shows
 * no call at all, null. Anything else shows its call. `target` is what the
 * step named besides, null when the call already says it or there is none.
 */
export function terminalCommand(step: SimulationJourneyStep): {
  command: string | null;
  target: string | null;
} {
  if (step.web?.kind === 'search')
    return {
      command: isArgumentsObject(step.web.query) ? null : step.web.query,
      target: null,
    };
  if (step.web?.kind === 'page')
    return { command: webAddress(step.web.url), target: null };
  if (step.action === 'web_search' || step.action === 'web_fetch')
    return { command: null, target: null };
  const target =
    step.subject === null || step.input.includes(step.subject)
      ? null
      : step.subject;
  return { command: step.input, target };
}

/** Seconds of the run over which a terminal scene types its command out. */
const TYPING_SECONDS = 1.5;

/**
 * As much of a terminal step's command as is typed `elapsed` seconds into
 * the step: all of it after `TYPING_SECONDS`, or half the step's length
 * when the step is shorter, so a quick step still shows it whole.
 */
export function typedSoFar(command: string, elapsed: number, length: number) {
  const span = Math.min(TYPING_SECONDS, length / 2);
  if (span <= 0 || elapsed >= span) return command;
  return command.slice(
    0,
    Math.floor((command.length * Math.max(elapsed, 0)) / span),
  );
}

/** One HTTP request the agent made, placed on the journey's clock. */
export interface PlayerRequest {
  readonly seq: number;
  readonly method: string;
  readonly url: string;
  /** Absent when no response came back. */
  readonly status: number | undefined;
  /** A response of 400 or above, or no response at all because it failed. */
  readonly failed: boolean;
  readonly ms: number;
  /** Seconds from the journey's first step, the clock the player runs on. */
  readonly seconds: number;
}

/**
 * The agent's own HTTP requests in the order they began. `origin` is when
 * the journey's first step happened, in milliseconds: each request is placed
 * by when it began against it. Setup and after-run traffic, and connections
 * that are not HTTP, are not requests the agent made.
 */
export function playerRequests(
  rows: readonly SimulationNetworkRow[],
  origin: number,
): PlayerRequest[] {
  return rows
    .flatMap((row) =>
      row.type === 'exchange' && row.phase === 'agent'
        ? [
            {
              seq: row.seq,
              method: row.method,
              url: row.url,
              status: row.status,
              failed:
                row.error !== undefined ||
                (row.status !== undefined && row.status >= 400),
              ms: row.ms,
              seconds: (Date.parse(row.startedAt) - origin) / 1000,
            },
          ]
        : [],
    )
    .sort((one, other) => one.seconds - other.seconds);
}

/** The request that began closest to the playhead; -1 when there is none. */
export function nearestRequest(
  requests: readonly PlayerRequest[],
  playhead: number,
) {
  let nearest = -1;
  let distance = Number.POSITIVE_INFINITY;
  requests.forEach((request, index) => {
    const away = Math.abs(request.seconds - playhead);
    if (away < distance) {
      nearest = index;
      distance = away;
    }
  });
  return nearest;
}

/** A red mark on the scrubber: a failed step, or a failed request. */
export type ScrubMarker =
  | { readonly kind: 'step'; readonly index: number; readonly seconds: number }
  | {
      readonly kind: 'request';
      readonly seq: number;
      readonly seconds: number;
    };

export function scrubMarkers(
  report: JourneyReport,
  requests: readonly PlayerRequest[],
): ScrubMarker[] {
  return [
    ...report.order.flatMap(({ step }, index) =>
      step.failed
        ? [{ kind: 'step' as const, index, seconds: step.startSeconds }]
        : [],
    ),
    ...requests.flatMap((request) =>
      request.failed
        ? [
            {
              kind: 'request' as const,
              seq: request.seq,
              seconds: request.seconds,
            },
          ]
        : [],
    ),
  ];
}
