import {
  SIMULATION_JOURNEY_SURFACES,
  type SimulationJourneyBrowser,
  type SimulationJourneyStep,
  type SimulationJourneySurface,
} from '@agentrail/contracts';
import { stepAt, type JourneyReport } from './journey-report';
import { shortAddress } from './journey-view';

/**
 * What the journey's Browser card draws, worked out once from the journey:
 * the replay's frame at a moment,
 * and the flight path's lanes, boxes and arrows. Pure: the journey in, the
 * figures out; the playhead only picks among them.
 */

export type BrowserPart = Extract<SimulationJourneyBrowser, { pages: unknown }>;
export type BrowserPage = BrowserPart['pages'][number];
export type BrowserInput = BrowserPart['inputs'][number];

/** Whether the run has a browser recording, page visits, or an unavailable reason. */
export function hasBrowserCard(browser: SimulationJourneyBrowser | null) {
  if (browser === null) return false;
  return 'unavailable' in browser || browser.pages.length > 0 || browser.video;
}

/** The browser's pages and inputs, or null for a run with none to show. */
export function browserPart(
  browser: SimulationJourneyBrowser | null,
): BrowserPart | null {
  return browser === null || 'unavailable' in browser ? null : browser;
}

/** The page the browser showed at a moment: the last one it reached by then. */
export function pageAt(
  browser: BrowserPart,
  seconds: number,
): BrowserPage | undefined {
  return browser.pages.findLast((page) => page.seconds <= seconds);
}

/** The next page with a screenshot after one, worth reading ahead. */
export function nextShot(
  browser: BrowserPart,
  page: BrowserPage | undefined,
): BrowserPage | undefined {
  const from = page === undefined ? -1 : browser.pages.indexOf(page);
  return browser.pages.slice(from + 1).find((one) => one.screenshot !== null);
}

/**
 * The clicks and typing a browser step made, to draw on its frame while it
 * is shown: those after the step before it started, up to the step after it.
 * The browser's command log and the agent's stream are written by different
 * processes, so a click is logged before the stream shows the call that made
 * it (measured: a click 5 s before its `browser_click`); a window around the
 * playhead alone would draw it over the step before, which shows no frame.
 */
export function inputsOfStep(
  browser: BrowserPart,
  step: { readonly after: number; readonly until: number },
) {
  return browser.inputs.filter(
    (input) => input.seconds > step.after && input.seconds <= step.until,
  );
}

/** The browser's screen, as the recorder captures it. */
export const SCREEN = { width: 1280, height: 800 } as const;

export type BrowserClick = Extract<BrowserInput, { kind: 'click' }>;

/** How long, in seconds of the run, the cursor takes to travel to a click. */
export const CURSOR_TRAVEL_SECONDS = 1;

/** How long a click's ripple runs, in real time, whatever the speed. */
export const RIPPLE_SECONDS = 1;

/**
 * Each click inside the recording at the moment the replay shows it
 * landing, in order. The browser logs a click before the agent's stream
 * shows the step that made it (see `inputsOfStep`), so a click logged while
 * a step off the browser is on the stage would land unseen. It lands on the
 * next browser step instead, however many steps off the browser come
 * between. The step's moments are shared out a second apart, or evenly over
 * a shorter step, among its own clicks and the ones moved onto it: each
 * moved click takes the next moment not already a click's own, so every
 * click has its own moment and the cursor travels to each.
 */
export function placedClicks(
  browser: BrowserPart,
  report: JourneyReport,
): BrowserClick[] {
  const placed: BrowserClick[] = [];
  const moved = new Map<number, BrowserClick[]>();
  for (const input of browser.inputs) {
    if (input.kind !== 'click') continue;
    if (input.seconds < 0 || input.seconds > report.seconds) continue;
    const index = stepAt(report, input.seconds);
    const owner =
      report.order[index]?.step.action === 'browse'
        ? -1
        : report.order.findIndex(
            ({ step }, place) => place > index && step.action === 'browse',
          );
    if (owner === -1) placed.push(input);
    else moved.set(owner, [...(moved.get(owner) ?? []), input]);
  }
  for (const [owner, clicks] of moved) {
    const start = report.order[owner]?.step.startSeconds ?? 0;
    const length = report.gaps[owner] ?? 0;
    const own = placed.filter(
      (click) => click.seconds >= start && click.seconds < start + length,
    );
    const slot = Math.min(
      CURSOR_TRAVEL_SECONDS,
      length / (clicks.length + own.length + 1),
    );
    let moment = 0;
    for (const click of clicks) {
      let at: number;
      do {
        moment += 1;
        at = start + slot * moment;
      } while (own.some((one) => Math.abs(one.seconds - at) < slot / 2));
      placed.push({ ...click, seconds: at });
    }
  }
  return placed.sort((one, other) => one.seconds - other.seconds);
}

/**
 * Where the cursor rests at the end of a step, for reduced motion, where the
 * playhead sits at the step's start and nothing glides: on the last click
 * before `until`, the next step's start. A click at that very moment is the
 * next step's.
 */
export function cursorRestingAt(
  clicks: readonly BrowserClick[],
  until: number,
): { x: number; y: number } | null {
  const last = clicks.findLast((click) => click.seconds < until);
  return last === undefined ? null : { x: last.x, y: last.y };
}

/**
 * Where the cursor is drawn on the screen at a moment: resting on the last
 * click, then gliding to the next one over the second before it lands. It
 * comes in from the middle of the screen for the first click, and is not
 * drawn before that, nor on a run that never clicked. `clicks` are
 * `placedClicks`.
 */
export function cursorAt(
  clicks: readonly BrowserClick[],
  playhead: number,
): { x: number; y: number } | null {
  const next = clicks.findIndex((click) => click.seconds > playhead);
  const last = next === -1 ? clicks.at(-1) : clicks[next - 1];
  const coming = next === -1 ? undefined : clicks[next];
  const resting = last === undefined ? null : { x: last.x, y: last.y };
  if (coming === undefined) return resting;
  const leaves = Math.max(
    coming.seconds - CURSOR_TRAVEL_SECONDS,
    last?.seconds ?? Number.NEGATIVE_INFINITY,
  );
  if (playhead < leaves) return resting;
  const from = resting ?? { x: SCREEN.width / 2, y: SCREEN.height / 2 };
  const share = (playhead - leaves) / (coming.seconds - leaves);
  // Eased in and out, as a hand moves a mouse.
  const eased = share * share * (3 - 2 * share);
  return {
    x: from.x + (coming.x - from.x) * eased,
    y: from.y + (coming.y - from.y) * eased,
  };
}

/** The click that landed in the last `within` seconds of the run, to ripple. */
export function clickAt(
  clicks: readonly BrowserClick[],
  playhead: number,
  within: number,
): BrowserClick | undefined {
  return clicks.findLast(
    (click) => click.seconds <= playhead && playhead - click.seconds < within,
  );
}

// ------------------------------------------------------------ flight path

/** One place the agent used: a page, a request, a server's tool, a search, or a step of its own. */
export interface FlightBox {
  key: string;
  surface: SimulationJourneySurface;
  label: string;
  /** Times it was used: every step that used it, collapsed ones counted whole. */
  times: number;
  /** Each step's place in the report's order. */
  steps: number[];
  failed: boolean;
  /** A page's address, without its query; null for anything else. */
  url: string | null;
  /**
   * The first screenshot the browser took of a page it showed, for its
   * thumbnail; null for anything else, and for a page the browser never
   * showed (one only fetched) or left before a screenshot was taken.
   */
  screenshot: number | null;
  /** Its column: the order the agent first used it in. */
  column: number;
}

export interface FlightEdge {
  from: string;
  to: string;
  /** Going back to something already used. */
  back: boolean;
  /** The step the arrow arrives with. */
  step: number;
}

export interface FlightPath {
  /** Only the surfaces the run used, in their fixed order. */
  lanes: SimulationJourneySurface[];
  boxes: FlightBox[];
  edges: FlightEdge[];
  switches: number;
  backs: number;
  /** Seconds on the product's surfaces, on a competitor's site and elsewhere. */
  split: { yours: number; competitor: number; other: number };
}

/** The surfaces that are the workspace's product. */
const YOURS: ReadonlySet<SimulationJourneySurface> = new Set([
  'website',
  'signup',
  'docs',
  'api',
  'mcp',
]);

/** The first web address in a step's call: a request's, a fetched page's. */
const ADDRESS = /https?:\/\/[^\s'"`<>|)]+/i;

/**
 * What a step used, as the flight path keys it: a page by its address, a
 * request by the address it called, an MCP tool by server and tool, a search
 * by its words. A step of the agent's own with no address is its own box.
 */
function placeOf(step: SimulationJourneyStep): { key: string; label: string } {
  if (step.web?.kind === 'page') {
    const url = pageKey(step.web.url);
    return { key: `page:${url}`, label: shortAddress(url) };
  }
  if (step.web?.kind === 'search')
    return { key: `search:${step.web.query}`, label: `“${step.web.query}”` };
  if (step.action === 'mcp_call' && step.subject !== null)
    return { key: `mcp:${step.subject}`, label: step.subject };
  const address =
    step.surface === 'computer' ? undefined : ADDRESS.exec(step.input)?.[0];
  if (address !== undefined)
    return { key: `request:${address}`, label: shortAddress(address) };
  return {
    key: `step:${String(step.seq)}:${step.input}`,
    label: step.input.split('\n')[0] ?? step.input,
  };
}

/**
 * The flight path: one lane per surface the run used, one box per place,
 * however often it was used (×N), and an arrow each time the agent moved
 * from one place to another, red and dashed when it went back to a place it
 * had already used. The final answer is no place.
 */
export function flightPath(
  report: JourneyReport,
  browser: BrowserPart | null,
): FlightPath {
  const boxes = new Map<string, FlightBox>();
  const visits: { key: string; step: number }[] = [];
  const split = { yours: 0, competitor: 0, other: 0 };
  let switches = 0;
  let lastSurface: SimulationJourneySurface | undefined;

  report.order.forEach(({ step }, index) => {
    if (step.action === 'final_answer' || step.action === 'message') return;
    // A browser call on no page (listing tabs before any opened) is no place
    // the agent went: it stays on the timeline, off the map.
    if (step.action === 'browse' && step.web === null && step.subject === null)
      return;
    const owner = ownerOf(step);
    if (owner !== null) split[owner] += Math.max(report.gaps[index] ?? 0, 0);
    if (lastSurface !== undefined && lastSurface !== step.surface)
      switches += 1;
    lastSurface = step.surface;

    const { key, label } = placeOf(step);
    const box = boxes.get(key);
    if (box === undefined) {
      boxes.set(key, {
        key,
        surface: step.surface,
        label,
        url: step.web?.kind === 'page' ? step.web.url : null,
        times: step.count,
        steps: [index],
        failed: step.failed,
        screenshot: screenshotOf(step, browser),
        column: boxes.size,
      });
    } else {
      box.times += step.count;
      box.steps.push(index);
      box.failed ||= step.failed;
      // A page fetched first and opened in the browser later is drawn by
      // its first screenshot all the same.
      box.screenshot ??= screenshotOf(step, browser);
    }
    if (visits.at(-1)?.key !== key) visits.push({ key, step: index });
  });

  const seen = new Set<string>();
  const edges: FlightEdge[] = [];
  visits.forEach((visit, index) => {
    const before = visits[index - 1];
    if (before !== undefined)
      edges.push({
        from: before.key,
        to: visit.key,
        back: seen.has(visit.key),
        step: visit.step,
      });
    seen.add(visit.key);
  });

  const used = new Set([...boxes.values()].map((box) => box.surface));
  return {
    lanes: SIMULATION_JOURNEY_SURFACES.filter((surface) => used.has(surface)),
    boxes: [...boxes.values()],
    edges,
    switches,
    backs: edges.filter((edge) => edge.back).length,
    split,
  };
}

/**
 * Whose time a step was: a competitor's site, the product's surfaces, or
 * anywhere else; null for the agent's own computer, which is no one's.
 */
function ownerOf(
  step: SimulationJourneyStep,
): keyof FlightPath['split'] | null {
  if (step.web?.kind === 'page' && step.web.site?.kind === 'competitor')
    return 'competitor';
  if (YOURS.has(step.surface)) return 'yours';
  return step.surface === 'other' ? 'other' : null;
}

/**
 * A page as two mentions of it compare: no fragment, no trailing slash, so
 * the browser's `https://example.com/` and a call's `https://example.com` are one.
 */
function pageKey(url: string) {
  return url.replace(/#.*$/, '').replace(/\/$/, '');
}

/** The browser's screenshots of a browser step's page, in order. */
function shotsOf(step: SimulationJourneyStep, browser: BrowserPart | null) {
  if (step.action !== 'browse' || step.web?.kind !== 'page' || browser === null)
    return [];
  const key = pageKey(step.web.url);
  return browser.pages.filter(
    (page) => page.screenshot !== null && pageKey(page.url) === key,
  );
}

/** A browser page's first screenshot, for its box. */
function screenshotOf(
  step: SimulationJourneyStep,
  browser: BrowserPart | null,
): number | null {
  return shotsOf(step, browser)[0]?.screenshot ?? null;
}

/**
 * The screenshot of a browser step's page as it was at that step: the last
 * the browser took of that page by the time the next step began (`until`),
 * else its first, taken after; null for a step that is no browser step or
 * whose page the browser has no screenshot of.
 */
export function stepScreenshot(
  step: SimulationJourneyStep,
  browser: BrowserPart | null,
  until: number,
): number | null {
  const shots = shotsOf(step, browser);
  return (
    (shots.findLast((page) => page.seconds <= until) ?? shots[0])?.screenshot ??
    null
  );
}

/**
 * What a went-back arrow says: the place it went back to, and how many steps
 * since the agent was last there, counted from its latest use before the
 * arrow, not its first; null for a forward arrow.
 */
export function wentBack(
  path: FlightPath,
  edge: FlightEdge,
): { place: string; after: number } | null {
  if (!edge.back) return null;
  const box = path.boxes.find((one) => one.key === edge.to);
  const last = box?.steps.findLast((step) => step < edge.step);
  if (box === undefined || last === undefined) return null;
  return { place: box.label, after: edge.step - last };
}
