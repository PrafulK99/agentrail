import type { SimulationJourneyStep } from '@agentrail/contracts';
import { expect, it } from 'vitest';
import {
  clickAt,
  cursorAt,
  cursorRestingAt,
  flightPath,
  inputsOfStep,
  placedClicks,
  stepScreenshot,
  wentBack,
} from './journey-browser';
import { journeyReport } from './journey-report';
import type { Journey } from './journey-view';

// A Claude Code run applying to a gig on JobBoard over MCP, in the order
// judging's steps record for prod run 01a201a0 (2026-11-22): the site, its
// auth guide and getting-started page twice each, the MCP guide, sign-up and
// sign-in requests, an MCP call, the email link opened twice, sign-in again.
// Times are spread for the example.
const page = (
  seq: number,
  action: 'browse' | 'web_fetch',
  url: string,
  surface: SimulationJourneyStep['surface'],
): SimulationJourneyStep => ({
  ...base(seq, surface),
  action,
  tool: action === 'browse' ? 'mcp__playwright__browser_navigate' : 'fetch',
  input: url,
  subject: action === 'browse' ? url : null,
  web: {
    kind: 'page',
    url,
    found: 'task',
    site: { kind: 'workspace_product', name: 'JobBoard' },
  },
});
const request = (seq: number, url: string): SimulationJourneyStep => ({
  ...base(seq, 'api'),
  action: 'command',
  tool: 'Bash',
  input: `curl -s -X POST ${url} -H 'content-type: application/json'`,
  subject: null,
  web: null,
});
function base(seq: number, surface: SimulationJourneyStep['surface']) {
  return {
    seq,
    lastSeq: seq,
    count: 1,
    startSeconds: seq * 10,
    files: [],
    check: null,
    failed: false,
    surface,
    network: [],
  };
}

const steps: SimulationJourneyStep[] = [
  page(1, 'web_fetch', 'https://gigs.example.com/', 'website'),
  page(2, 'web_fetch', 'https://gigs.example.com/auth.md', 'website'),
  page(
    3,
    'web_fetch',
    'https://gigs.example.com/docs/getting-started',
    'signup',
  ),
  page(4, 'web_fetch', 'https://gigs.example.com/auth.md', 'website'),
  page(
    5,
    'web_fetch',
    'https://gigs.example.com/docs/getting-started',
    'signup',
  ),
  page(6, 'web_fetch', 'https://gigs.example.com/docs/mcp.md', 'docs'),
  request(7, 'https://gigs.example.com/api/members'),
  request(8, 'https://gigs.example.com/api/members/login'),
  {
    ...base(9, 'mcp'),
    action: 'mcp_call',
    tool: 'mcp__jobboard__search_gigs',
    input: '{"query":"code review"}',
    subject: 'jobboard · search_gigs',
    web: null,
  },
  page(10, 'browse', 'https://gigs.example.com/verify', 'website'),
  page(11, 'browse', 'https://gigs.example.com/verify', 'website'),
  request(12, 'https://gigs.example.com/api/members/login'),
  {
    ...base(13, 'computer'),
    action: 'final_answer',
    tool: null,
    input: 'Applied to the code-review gig.',
    subject: null,
    web: null,
  },
];

const journey: Journey = {
  attempt: 1,
  steps: steps.length,
  seconds: 140,
  stages: [
    {
      stage: 'research',
      state: 'reached',
      seconds: 140,
      entries: [{ after: null, startSeconds: 10, seconds: 130, steps }],
    },
  ],
  networkRecorded: null,
  damagedLines: [],
  browser: null,
};

// Fails if someone keys the boxes by step instead of by address: the email
// link would be two boxes, sign-in would be two, and no arrow would go back.
it('collapses each address into one box and marks every return to one', () => {
  const path = flightPath(journeyReport(journey), null);
  expect(path.lanes).toEqual(['website', 'signup', 'docs', 'api', 'mcp']);
  expect(path.boxes.map((box) => [box.surface, box.label, box.times])).toEqual([
    ['website', 'gigs.example.com', 1],
    ['website', 'gigs.example.com/auth.md', 2],
    ['signup', 'gigs.example.com/docs/getting-started', 2],
    ['docs', 'gigs.example.com/docs/mcp.md', 1],
    ['api', 'gigs.example.com/api/members', 1],
    ['api', 'gigs.example.com/api/members/login', 2],
    ['mcp', 'jobboard · search_gigs', 1],
    ['website', 'gigs.example.com/verify', 2],
  ]);
  expect(
    path.edges
      .filter((edge) => edge.back)
      .map((edge) => edge.to.replace(/^[a-z]+:/, '')),
  ).toEqual([
    'https://gigs.example.com/auth.md',
    'https://gigs.example.com/docs/getting-started',
    'https://gigs.example.com/api/members/login',
  ]);
  // The final answer is no place; everything else is the product's.
  expect(path.split).toEqual({ yours: 120, competitor: 0, other: 0 });
});

// Fails if someone draws clicks by a window around the playhead: the
// Buildrunner click is logged at 25.86 s, before the stream shows its
// `browser_click` at 31 s, while an off-browser step (22 s) is on screen.
it('draws a click on the browser step that made it', () => {
  const browser = {
    video: false,
    videoStartSeconds: null,
    pages: [],
    inputs: [{ seconds: 25.856, kind: 'click' as const, x: 160, y: 551 }],
  };
  expect(inputsOfStep(browser, { after: 22, until: 34 })).toHaveLength(1);
  expect(inputsOfStep(browser, { after: 31, until: 40 })).toHaveLength(0);
});

// Fails if someone counts a return from the place's first use instead of its
// latest: the pricing page, used at steps 0 and 3 of the order, is gone back
// to at step 5, two steps after the agent was last there, not five.
it('counts a return from the last time the agent was at that place', () => {
  const pricing = {
    key: 'page:https://gigs.example.com/pricing',
    surface: 'website' as const,
    label: 'gigs.example.com/pricing',
    times: 3,
    steps: [0, 3, 5],
    failed: false,
    url: 'https://gigs.example.com/pricing',
    screenshot: null,
    column: 0,
  };
  const path = {
    lanes: ['website' as const],
    boxes: [pricing],
    edges: [],
    switches: 0,
    backs: 2,
    split: { yours: 0, competitor: 0, other: 0 },
  };
  const back = { from: 'page:other', to: pricing.key, back: true, step: 5 };
  expect(wentBack(path, back)).toEqual({
    place: 'gigs.example.com/pricing',
    after: 2,
  });
  expect(wentBack(path, { ...back, back: false })).toBeNull();
});

// Run 01a20734's shape: Codex fetched www.agentrail.co, then opened it in
// the browser, which wrote it with a trailing slash and screenshotted it.
const fetchedThenBrowsed: Journey = {
  ...journey,
  stages: [
    {
      stage: 'research',
      state: 'reached',
      seconds: 30,
      entries: [
        {
          after: null,
          startSeconds: 10,
          seconds: 20,
          steps: [
            page(1, 'web_fetch', 'https://www.agentrail.co', 'website'),
            page(2, 'browse', 'https://www.agentrail.co', 'website'),
            page(3, 'browse', 'https://www.agentrail.co', 'website'),
          ],
        },
      ],
    },
  ],
};
const shots = {
  video: false,
  videoStartSeconds: null,
  pages: [
    { seconds: 21, url: 'https://www.agentrail.co/', screenshot: 1 },
    { seconds: 29, url: 'https://www.agentrail.co/', screenshot: 2 },
  ],
  inputs: [],
};

// Fails if someone takes a box's thumbnail from its first step alone, or
// matches pages by their exact address: a page fetched before it was opened
// in the browser would show no thumbnail (www.agentrail.co ×3 on 01a20734).
it('draws a page by its screenshot though it was fetched before it was opened', () => {
  const path = flightPath(journeyReport(fetchedThenBrowsed), shots);
  expect(
    path.boxes.map((box) => [box.label, box.times, box.screenshot]),
  ).toEqual([['www.agentrail.co', 3, 1]]);
});

// Fails if someone shows a browser row the page's first screenshot whatever
// its time, or any screenshot on a step that is no browser step.
it('shows each browser step the page as it was by the next step', () => {
  const [fetched, first, second] =
    fetchedThenBrowsed.stages[0]?.entries[0]?.steps ?? [];
  if (!fetched || !first || !second) throw new Error('no steps');
  expect(stepScreenshot(fetched, shots, 30)).toBeNull();
  expect(stepScreenshot(first, shots, 25)).toBe(1);
  expect(stepScreenshot(second, shots, 40)).toBe(2);
  expect(stepScreenshot(first, shots, 5)).toBe(1);
});

// Fails if someone draws a browser call on no page as a place: listing the
// tabs before any page opened was a box of raw JSON in "Other sites", and a
// switch of surface that never happened.
it('keeps a browser call on no page off the map', () => {
  const tabs: SimulationJourneyStep = {
    ...base(0, 'other'),
    action: 'browse',
    tool: 'mcp__playwright__browser_tabs',
    input: '{"action":"list"}',
    subject: null,
    web: null,
  };
  const withTabs: Journey = {
    ...journey,
    stages: [
      {
        stage: 'research',
        state: 'reached',
        seconds: 140,
        entries: [
          {
            after: null,
            startSeconds: 0,
            seconds: 140,
            steps: [tabs, ...steps],
          },
        ],
      },
    ],
  };
  const path = flightPath(journeyReport(withTabs), null);
  expect(path.boxes.some((box) => box.label.includes('action'))).toBe(false);
  expect(path.switches).toBe(flightPath(journeyReport(journey), null).switches);
});

// Two clicks: top left at 5 s, lower middle at 10 s.
const clicks = [
  { seconds: 5, kind: 'click' as const, x: 100, y: 100 },
  { seconds: 10, kind: 'click' as const, x: 300, y: 500 },
];

it.each([
  // Nothing drawn before the cursor sets off for the first click.
  [3, null],
  // Halfway from the middle of the 1280 by 800 screen to the first click.
  [4.5, { x: 370, y: 250 }],
  // Resting on the first click until the second before the next.
  [7, { x: 100, y: 100 }],
  // Halfway to the second click.
  [9.5, { x: 200, y: 300 }],
  // Resting on the last click after it.
  [12, { x: 300, y: 500 }],
])('puts the cursor at %s seconds at %o', (playhead, at) => {
  expect(cursorAt(clicks, playhead)).toEqual(at);
});

it('ripples a click only while it has just landed', () => {
  expect(clickAt(clicks, 10.3, 0.6)?.seconds).toBe(10);
  expect(clickAt(clicks, 11, 0.6)).toBeUndefined();
  expect(clickAt(clicks, 9.9, 0.6)).toBeUndefined();
});

it('lands a click logged during a step off the browser on the browser step after it', () => {
  // A request at 10 s, then the browser at 20 s, then the browser again at
  // 40 s. The browser logged one click at 15 s, while the request was on the
  // stage, and one at 30 s during the first browser step.
  const browserAt = (seq: number, startSeconds: number) => ({
    ...page(seq, 'browse', 'https://gigs.example.com/', 'website'),
    startSeconds,
  });
  const report = journeyReport({
    ...journey,
    seconds: 50,
    stages: [
      {
        stage: 'research',
        state: 'reached',
        seconds: 40,
        entries: [
          {
            after: null,
            startSeconds: 10,
            seconds: 40,
            steps: [
              {
                ...request(1, 'https://gigs.example.com/api'),
                startSeconds: 10,
              },
              browserAt(2, 20),
              browserAt(3, 40),
            ],
          },
        ],
      },
    ],
  });
  const placed = placedClicks(
    {
      video: false,
      videoStartSeconds: null,
      pages: [],
      inputs: [
        { seconds: 15, kind: 'click', x: 10, y: 10 },
        { seconds: 22, kind: 'type', characters: 4 },
        { seconds: 30, kind: 'click', x: 20, y: 20 },
      ],
    },
    report,
  );
  // The first lands a second into the browser step, so its glide and ripple
  // are on the stage; the second, already on a browser step, stays put.
  expect(placed.map((click) => click.seconds)).toEqual([21, 30]);
});

// The run Skip idle and reduced motion must both get right: two requests,
// then a two-second browser step, then the browser again. The browser logged
// one click during each request.
const twoRequestsThenBrowser = () => {
  const at = (step: SimulationJourneyStep, startSeconds: number) => ({
    ...step,
    startSeconds,
  });
  return journeyReport({
    ...journey,
    seconds: 30,
    stages: [
      {
        stage: 'research',
        state: 'reached',
        seconds: 20,
        entries: [
          {
            after: null,
            startSeconds: 10,
            seconds: 20,
            steps: [
              at(request(1, 'https://gigs.example.com/api'), 10),
              at(request(2, 'https://gigs.example.com/api/keys'), 15),
              at(page(3, 'browse', 'https://gigs.example.com/', 'website'), 20),
              at(
                page(4, 'browse', 'https://gigs.example.com/keys', 'website'),
                22,
              ),
            ],
          },
        ],
      },
    ],
  });
};
const twoClicks = {
  video: false,
  videoStartSeconds: null,
  pages: [],
  inputs: [
    { seconds: 11, kind: 'click' as const, x: 10, y: 10 },
    { seconds: 16, kind: 'click' as const, x: 20, y: 20 },
  ],
};

it('lands clicks logged several steps before the browser on it, each at its own moment', () => {
  const placed = placedClicks(twoClicks, twoRequestsThenBrowser());
  // Both move past the second request onto the browser step at 20, spread
  // evenly over its two seconds, in the order they were logged.
  expect(placed.map((click) => [click.seconds, click.x])).toEqual([
    [20 + 2 / 3, 10],
    [20 + 4 / 3, 20],
  ]);
});

it('rests the cursor on a browser step’s last click under reduced motion', () => {
  const placed = placedClicks(twoClicks, twoRequestsThenBrowser());
  // The playhead sits at 20, the step's start, before either click: the
  // cursor shows where the step's clicks left it, by the next step at 22.
  expect(cursorRestingAt(placed, 22)).toEqual({ x: 20, y: 20 });
  expect(cursorRestingAt(placed, 15)).toBeNull();
});

// A request, then the browser at 10 and again at 20, in a 30-second run.
const requestThenBrowser = () => {
  const at = (step: SimulationJourneyStep, startSeconds: number) => ({
    ...step,
    startSeconds,
  });
  return journeyReport({
    ...journey,
    seconds: 30,
    stages: [
      {
        stage: 'research',
        state: 'reached',
        seconds: 30,
        entries: [
          {
            after: null,
            startSeconds: 0,
            seconds: 30,
            steps: [
              at(request(1, 'https://gigs.example.com/api'), 0),
              at(page(2, 'browse', 'https://gigs.example.com/', 'website'), 10),
              at(
                page(3, 'browse', 'https://gigs.example.com/keys', 'website'),
                20,
              ),
            ],
          },
        ],
      },
    ],
  });
};
const clicksAt = (...clicks: [number, number][]) => ({
  video: false,
  videoStartSeconds: null,
  pages: [],
  inputs: clicks.map(([seconds, x]) => ({
    seconds,
    kind: 'click' as const,
    x,
    y: 0,
  })),
});

it('gives clicks moved onto a browser step moments of their own beside its own clicks', () => {
  // Two clicks logged during the request, at 5 and 6, and the browser
  // step's own at 11: the moved ones take 12 and 13, not 11 and 12.
  const placed = placedClicks(
    clicksAt([5, 1], [6, 2], [11, 3]),
    requestThenBrowser(),
  );
  expect(placed.map((click) => [click.seconds, click.x])).toEqual([
    [11, 3],
    [12, 1],
    [13, 2],
  ]);
});

it('counts a click at a step’s very start as that step’s under reduced motion', () => {
  const placed = placedClicks(clicksAt([10, 7]), requestThenBrowser());
  // The request runs up to 10; the browser step from 10 to 20 clicked at 10.
  expect(cursorRestingAt(placed, 10)).toBeNull();
  expect(cursorRestingAt(placed, 20)).toEqual({ x: 7, y: 0 });
});
