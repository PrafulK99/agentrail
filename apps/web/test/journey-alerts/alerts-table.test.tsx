// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import type { z } from 'zod';
import type {
  JourneyAlertJob,
  JourneyAlertOutsideStop,
  JourneyAlertsTableResponse,
  JourneyAlertStopTableResponse,
  JourneyAlertTableRow,
} from '@agentrail/contracts';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/errors';
import { useNewJourneyAlertStops } from '../../api/journey-alerts/queries';
import { alertsCopy as copy } from '../../features/journey-alerts/copy';
import { AlertsScreen } from '../../features/journey-alerts/screen';
import { routes } from '../../lib/routes';
import { button, click, prepareDom, render, settle } from '../support/render';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
const sample = vi.hoisted(() => ({ empty: null as boolean | null }));

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(nextSearch),
  usePathname: () => routes.alerts,
}));
vi.mock('@agentrail/web-auth', () => ({
  useSession: () => ({ user: { id: 'user' } }),
}));
vi.mock('../../lib/organization-context', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useOrganization: () => ({
    organization: { id: 'org' },
    workspace: { id: 'workspace', name: 'Northwind' },
    role: 'member',
  }),
}));
vi.mock('../../lib/auth/use-api', () => ({ useApi: () => api }));
vi.mock('../../lib/auth/actions', () => ({ reauthenticate: vi.fn() }));
vi.mock('@agentrail/ui/components/sonner', () => ({ toast }));
vi.mock('../../features/tour/page-sample', () => ({
  PageSample: ({
    empty,
    children,
  }: {
    empty: boolean;
    children: ReactNode;
  }) => {
    sample.empty = empty;
    return children;
  },
}));

const BASE = '/v1/workspaces/workspace/journey-alerts';
const OUTSIDE_ID = '01900000-0000-7000-8000-0000000000b1';
const JOB_STOP_ID = '01900000-0000-7000-8000-0000000000b2';
const RESOLVED_ID = '01900000-0000-7000-8000-0000000000b3';
const WORKFLOW_ID = '01900000-0000-7000-8000-0000000000c1';
const OLD = '2026-10-01T09:00:00.000Z';

type Request = { method: string; path: string; query: URLSearchParams };

// What the fake server holds and was asked, set by each test.
let nextSearch: string;
let rows: JourneyAlertTableRow[];
let requests: Request[];
let hasAnyStops: boolean;
let muteFailure: ApiError | null;
let jobAnswers: { answer: string; count: number }[];

const agents = [
  { name: 'ChatGPT agent', model: null, count: 6 },
  { name: 'Perplexity', model: null, count: 4 },
  { name: 'Claude Code', model: 'claude-sonnet-5-5', count: 2 },
];

function row(
  overrides: Partial<JourneyAlertTableRow> &
    Pick<JourneyAlertTableRow, 'stopId' | 'number'>,
): JourneyAlertTableRow {
  return {
    state: 'open',
    muted: false,
    kind: 'outside',
    category: 'outside',
    title: 'api.example.com',
    reason: 'Not found (404)',
    surface: 'api',
    host: 'api.example.com',
    stopped: 12,
    previousStopped: 48,
    agents: 3,
    firstSeenAt: OLD,
    ...overrides,
  };
}

function outsideOf(alert: JourneyAlertTableRow): JourneyAlertOutsideStop {
  return {
    stopId: alert.stopId,
    surface: 'api',
    host: alert.title,
    answer: '404',
    stopped: alert.stopped,
    previousStopped: alert.previousStopped,
    agents,
    proven: alert.stopped,
    inferred: 0,
    perDay: [],
    firstSeenAt: alert.firstSeenAt,
    replay: null,
  };
}

function jobOf(alert: JourneyAlertTableRow): JourneyAlertJob {
  const counts = { counted: 9, finished: 4, stopped: 5, waitingOnSignIn: 0 };
  return {
    workflowId: WORKFLOW_ID,
    title: 'Send an email',
    ...counts,
    previous: counts,
    proven: 9,
    inferred: 0,
    agents: [],
    perDay: [],
    steps: [
      {
        key: 'domain',
        title: 'Add a sending domain',
        inJob: true,
        lines: [
          {
            kind:
              alert.category === 'outside'
                ? 'did_not_continue'
                : alert.category,
            stopped: alert.stopped,
            previousStopped: alert.previousStopped,
            answers: jobAnswers,
            agents,
            proven: alert.stopped,
            inferred: 0,
            stopId: alert.stopId,
            firstSeenAt: alert.firstSeenAt,
            replay: null,
          },
        ],
      },
    ],
  };
}

// The server's table: search and category before the tab counts, the tab
// before the category counts, the most stopped first.
function listOf(query: URLSearchParams): JourneyAlertsTableResponse {
  const tab = query.get('tab') ?? 'open';
  const kind = query.get('kind');
  const q = query.get('q')?.toLowerCase();
  const counts = { open: 0, resolved: 0, muted: 0 };
  const kindCounts = { job: 0, outside: 0 };
  const alerts: JourneyAlertTableRow[] = [];
  for (const alert of rows) {
    const rowTab = alert.muted ? 'muted' : alert.state;
    if (q && !`${alert.title} ${alert.reason}`.toLowerCase().includes(q))
      continue;
    const kindOk = kind === null || alert.kind === kind;
    if (kindOk) counts[rowTab] += 1;
    if (rowTab !== tab) continue;
    kindCounts[alert.kind] += 1;
    if (kindOk) alerts.push(alert);
  }
  return {
    period: '7d',
    jobs: rows.filter((one) => one.kind === 'job').map(jobOf),
    outside: rows.filter((one) => one.kind === 'outside').map(outsideOf),
    probes: 0,
    newStops: 0,
    hasAnyStops,
    settlementWindowMinutes: 1440,
    alerts: alerts.toSorted((a, b) => b.stopped - a.stopped),
    counts,
    kindCounts,
  };
}

function stopOf(alert: JourneyAlertTableRow): JourneyAlertStopTableResponse {
  const outside = alert.kind === 'outside';
  return {
    stopId: alert.stopId,
    kind: alert.kind,
    line: alert.category === 'outside' ? null : alert.category,
    stepKey: outside ? null : 'domain',
    stepTitle: outside ? null : 'Add a sending domain',
    surface: outside ? 'api' : null,
    host: outside ? alert.title : null,
    answer: outside ? '404' : null,
    outsideBreakdown: outside
      ? {
          primaryCategory: 'missing_web_page',
          summary: 'Agents follow install links that are not published.',
          sampledJourneys: alert.stopped,
          topRequests: [
            {
              request: 'GET /docs/install',
              count: alert.stopped,
              category: 'missing_web_page',
              explanation: 'The install guide is not published.',
            },
          ],
        }
      : null,
    firstSeenAt: alert.firstSeenAt,
    stopped: alert.stopped,
    agents,
    finishedAgents: outside ? null : [],
    proven: alert.stopped,
    inferred: 0,
    recentJourney: null,
    replay: null,
    state: alert.state,
    muted: alert.muted,
    number: alert.number,
  };
}

function find(stopId: string) {
  const alert = rows.find((one) => one.stopId === stopId);
  if (!alert) throw new ApiError(404, 'NOT_FOUND', 'Alert not found.');
  return alert;
}

async function api<T>(
  path: string,
  schema: z.ZodType<T>,
  options?: { method?: string; body?: unknown },
): Promise<T> {
  const url = new URL(path, 'https://api.example.com');
  const method = options?.method ?? 'GET';
  requests.push({ method, path: url.pathname, query: url.searchParams });
  await Promise.resolve();
  const rest = url.pathname.slice(BASE.length);
  if (rest === '') return schema.parse(listOf(url.searchParams));
  if (rest === '/badge')
    return schema.parse({
      newStops: rows.filter((one) => one.state === 'open' && !one.muted).length,
    });
  if (rest === '/seen') return schema.parse({});
  const [, , stopId = '', action] = rest.split('/');
  if (action === 'journeys')
    return schema.parse({ items: [], nextCursor: null });
  const alert = find(stopId);
  if (action === 'mute' || action === 'unmute') {
    if (muteFailure) throw muteFailure;
    alert.muted = action === 'mute';
    return schema.parse({ state: alert.state, muted: alert.muted });
  }
  if (action === 'state') {
    const body = options?.body as { state: 'open' | 'resolved' };
    alert.state = body.state;
    return schema.parse({ state: alert.state, muted: alert.muted });
  }
  return schema.parse(stopOf(alert));
}

beforeAll(() => {
  prepareDom();
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  nextSearch = '';
  window.history.replaceState(null, '', routes.alerts);
  rows = [
    row({ stopId: OUTSIDE_ID, number: 42 }),
    row({
      stopId: JOB_STOP_ID,
      number: 7,
      kind: 'job',
      category: 'did_not_continue',
      title: 'Send an email → Add a sending domain',
      reason: 'Did not continue',
      surface: null,
      host: null,
      stopped: 5,
      previousStopped: 0,
      firstSeenAt: new Date(Date.now() - 86_400_000).toISOString(),
    }),
    row({
      stopId: RESOLVED_ID,
      number: 3,
      title: 'docs.example.com',
      state: 'resolved',
    }),
  ];
  requests = [];
  hasAnyStops = true;
  muteFailure = null;
  jobAnswers = [];
  sample.empty = null;
  toast.success.mockReset();
  toast.error.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
});

function BadgeProbe() {
  return (
    <output data-testid="badge">{String(useNewJourneyAlertStops())}</output>
  );
}

async function show(search = '') {
  nextSearch = search;
  window.history.replaceState(
    null,
    '',
    search ? `${routes.alerts}?${search}` : routes.alerts,
  );
  const view = await render(
    <>
      <AlertsScreen />
      <BadgeProbe />
    </>,
  );
  await settle();
  return view;
}

const cardList = () => document.querySelector(`ul[aria-label="${copy.title}"]`);
const cards = () =>
  [...(cardList()?.querySelectorAll(':scope > li') ?? [])].map(
    (one) => one.textContent,
  );
const tabs = () =>
  [...document.querySelectorAll('[data-slot="segmented-control-item"]')].map(
    (one) => one.textContent,
  );
const sheet = () => document.querySelector('[role="dialog"]');
const badgeReads = () =>
  requests.filter((one) => one.path === `${BASE}/badge`).length;
function cardButton(text: string) {
  const found = [...(cardList()?.querySelectorAll('button') ?? [])].find(
    (one) => one.textContent.includes(text),
  );
  if (!(found instanceof HTMLElement)) throw new Error(`no card ${text}`);
  return found;
}
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )?.set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await Promise.resolve();
  });
  // The search is sent once typing rests.
  await act(async () => {
    vi.advanceTimersByTime(300);
    await Promise.resolve();
  });
  await settle();
}
const lastList = () =>
  requests.filter((one) => one.path === BASE && one.method === 'GET').at(-1);

// Fails if the page stops asking for the table view (and so loses the
// numbers, tabs and counts), goes back to rows grouped under their job, drops
// the square category mark or agent logos, or stops showing the alert number,
// the change or the New pill.
it('lists one card per alert with its status, change, square mark and agent logos', async () => {
  const view = await show();
  expect(lastList()?.query.get('view')).toBe('table');
  expect(lastList()?.query.get('tab')).toBe('open');
  expect(lastList()?.query.get('period')).toBe('7d');
  expect(tabs()).toEqual(['Open2', 'Resolved1']);
  expect(cardList()?.classList.contains('lg:grid-cols-4')).toBe(true);
  const items = [...(cardList()?.querySelectorAll(':scope > li') ?? [])];
  expect(cards()).toEqual([
    expect.stringMatching(
      /^ALR-42Openapi\.example\.comNot found \(404\)12 stops↓ from 48Outside jobChatGPT agent, Perplexity, Claude Code.*\+1$/,
    ),
    expect.stringMatching(
      /^ALR-7NewSend an email → Add a sending domainDid not continue5 stops↑ from 0Did not continue/,
    ),
  ]);
  expect(
    items[0]?.querySelector('[data-slot="alert-category-mark"]')?.className,
  ).toContain('rounded-[1px]');
  expect(
    items[0]?.querySelectorAll(
      '[data-slot="alert-agent-logos"] [data-slot="logo-mark"]',
    ),
  ).toHaveLength(2);
  view.unmount();
});

// Fails if unrecognized actors without logos render broken marks instead of
// falling back cleanly to muted text.
it('falls back to muted actor names when no agent logo matches', async () => {
  const original = [...agents];
  agents.splice(
    0,
    agents.length,
    { name: 'curl', model: null, count: 2 },
    { name: 'mapper', model: null, count: 1 },
  );
  try {
    const view = await show();
    const firstCard = cardList()?.querySelector(':scope > li');
    expect(
      firstCard?.querySelector('[data-slot="alert-agent-logos"]'),
    ).toBeNull();
    expect(firstCard?.textContent).toContain('curl, mapper');
    view.unmount();
  } finally {
    agents.splice(0, agents.length, ...original);
  }
});

// Fails if Pi stops matching its shipped agent mark or if a substring lookalike
// such as "not-claude" falsely renders a Claude logo instead of plain text.
it('renders the shipped mark for Pi and leaves lookalike names like not-claude as plain text', async () => {
  const original = [...agents];
  try {
    agents.splice(0, agents.length, { name: 'Pi', model: null, count: 3 });
    const piView = await show();
    const piCard = cardList()?.querySelector(':scope > li');
    expect(
      piCard?.querySelectorAll(
        '[data-slot="alert-agent-logos"] [data-slot="logo-mark"]',
      ),
    ).toHaveLength(1);
    expect(
      piCard?.querySelector('[data-slot="alert-agent-logos"] [title="Pi"]'),
    ).not.toBeNull();
    piView.unmount();

    agents.splice(0, agents.length, {
      name: 'not-claude',
      model: null,
      count: 2,
    });
    const fakeView = await show();
    const fakeCard = cardList()?.querySelector(':scope > li');
    expect(
      fakeCard?.querySelector('[data-slot="alert-agent-logos"]'),
    ).toBeNull();
    expect(fakeCard?.textContent).toContain('not-claude');
    fakeView.unmount();
  } finally {
    agents.splice(0, agents.length, ...original);
  }
});

// Fails if the category filter or the search is applied to rows already
// loaded instead of asked of the server, or stops living in the URL, or
// Clear filters stops clearing them.
it('asks the server for the category and search, keeps them in the URL, and clears them', async () => {
  const view = await show();
  await click(button(view.container, copy.filter));
  const outside = [
    ...document.querySelectorAll('[data-slot="filter-chip"]'),
  ].find((chip) => chip.textContent.startsWith(copy.kinds.outside));
  if (!(outside instanceof HTMLElement)) throw new Error('no Outside chip');
  expect(outside.textContent).toBe(`${copy.kinds.outside}1`);
  await click(outside);
  await click(button(document.body, copy.showResults));
  await settle();
  expect(window.location.search).toBe('?kind=outside');
  expect(lastList()?.query.get('kind')).toBe('outside');
  expect(cards()).toEqual([expect.stringContaining('ALR-42')]);

  const search = view.container.querySelector('input[type="search"]');
  if (!(search instanceof HTMLInputElement)) throw new Error('no search');
  await type(search, 'install');
  expect(window.location.search).toBe('?kind=outside&q=install');
  expect(lastList()?.query.get('q')).toBe('install');
  expect(cards()).toEqual([]);

  await click(button(view.container, copy.clearFilters));
  await settle();
  expect(window.location.search).toBe('');
  expect(cards()).toHaveLength(2);
  view.unmount();
});

// Fails if a card stops opening the sheet at ?alert=, if Next stops stepping
// through the table's order, or if the sheet stops showing the facts and
// each failing request with its count.
it('opens the alert sheet from a card and steps to the next alert', async () => {
  const view = await show();
  await click(cardButton('api.example.com'));
  await settle();
  expect(window.location.search).toBe(`?alert=${OUTSIDE_ID}`);
  const dialog = sheet();
  expect(dialog?.textContent).toContain('ALR-42');
  expect(dialog?.textContent).toContain('Outside job · Not found (404)');
  expect(dialog?.textContent).toContain(
    'Stopped12Before48AgentsChatGPT agent, Perplexity +1',
  );
  expect(dialog?.textContent).toContain('GET /docs/install · 12');

  await click(button(document.body, copy.sheet.next));
  await settle();
  expect(window.location.search).toBe(
    `?alert=${JOB_STOP_ID}&job=${WORKFLOW_ID}`,
  );
  expect(sheet()?.textContent).toContain('ALR-7');
  view.unmount();
});

// Fails if an alert opened from a link outside the table (here a muted job
// alert on the Open tab) words its reason differently from the table, as the
// sheet does once an action moves its alert out of the tab; or if the sheet
// shows the stopped count a second time beside its facts.
it('words a job alert outside the table as the table does, its count once', async () => {
  jobAnswers = [
    { answer: '422', count: 3 },
    { answer: '403', count: 2 },
  ];
  rows[1] = {
    ...(rows[1] as JourneyAlertTableRow),
    muted: true,
    category: 'refused',
    reason: 'Rejected it as invalid (422) ×3, refused access (403) ×2',
  };
  const view = await show(`stop=${JOB_STOP_ID}`);
  const dialog = sheet();
  expect(dialog?.textContent).toContain('Send an email → Add a sending domain');
  expect(dialog?.textContent).toContain(
    'Job stop · Rejected it as invalid (422) ×3, refused access (403) ×2',
  );
  expect(dialog?.textContent).toContain('Stopped5');
  expect(dialog?.textContent).not.toContain('5 journeys stopped here');
  view.unmount();
});

// Fails if Mute or Mark as expected closes the sheet, stops saying what it
// did, leaves the tabs or the sidebar badge stale, or stops reaching its
// route; or if the footer offers the wrong opposite action afterwards.
it('mutes and marks an alert as expected with the sheet kept open', async () => {
  const view = await show(`stop=${OUTSIDE_ID}`);
  const badgeBefore = badgeReads();
  await click(button(document.body, copy.sheet.mute));
  await settle();
  expect(
    requests.some(
      (one) =>
        one.method === 'POST' &&
        one.path === `${BASE}/stops/${OUTSIDE_ID}/mute`,
    ),
  ).toBe(true);
  expect(toast.success).toHaveBeenLastCalledWith(copy.sheet.muted);
  expect(sheet()).not.toBeNull();
  expect(button(document.body, copy.sheet.unmute)).toBeDefined();
  expect(tabs()).toEqual(['Open1', 'Resolved1', 'Muted1']);
  expect(badgeReads()).toBeGreaterThan(badgeBefore);

  await click(button(document.body, copy.sheet.markExpected));
  await settle();
  expect(
    requests.some(
      (one) =>
        one.method === 'PUT' &&
        one.path === `${BASE}/stops/${OUTSIDE_ID}/state`,
    ),
  ).toBe(true);
  expect(toast.success).toHaveBeenLastCalledWith(copy.sheet.markedExpected);
  expect(sheet()).not.toBeNull();
  expect(button(document.body, copy.sheet.markOpen)).toBeDefined();
  view.unmount();
});

// Fails if a failed action is swallowed, or shown in words other than the
// API's own.
it("shows a failed mute in the API's words", async () => {
  muteFailure = new ApiError(
    403,
    'FORBIDDEN',
    'Only people in this workspace can mute its alerts.',
  );
  const view = await show(`stop=${OUTSIDE_ID}`);
  await click(button(document.body, copy.sheet.mute));
  await settle();
  expect(toast.error).toHaveBeenLastCalledWith(
    'Only people in this workspace can mute its alerts.',
  );
  expect(toast.success).not.toHaveBeenCalled();
  view.unmount();
});

// Fails if an empty last 24 hours sends a workspace with alerts into the
// sample, or stops saying journeys have not settled and offering 7 days.
it('says nothing has settled in the last 24 hours and offers 7 days', async () => {
  rows = [];
  const view = await show('period=24h');
  expect(sample.empty).toBe(false);
  expect(view.container.textContent).toContain(copy.settlement24hTitle);
  await click(button(view.container, copy.viewSevenDays));
  expect(window.location.search).toBe('');
  view.unmount();
});

// Fails if a workspace that has never had an alert stops getting the
// sample, or the page stops saying there are none yet.
it('marks the sample empty only when the workspace has never had an alert', async () => {
  rows = [];
  hasAnyStops = false;
  const view = await show();
  expect(sample.empty).toBe(true);
  expect(view.container.textContent).toContain(copy.emptyTitle);
  view.unmount();
});
