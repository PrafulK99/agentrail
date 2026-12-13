// @vitest-environment jsdom
import { act } from 'react';
import type { z } from 'zod';
import {
  recommendationSummarySchema,
  type RecommendationDetail,
  type RecommendationListResponse,
} from '@agentrail/contracts';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/errors';
import { useOpenRecommendationCount } from '../../api/recommendations/queries';
import { TopBarActionsContext } from '../../components/layout/top-bar-actions';
import { recommendationsCopy as copy } from '../../features/recommendations/copy';
import { RecommendationsScreen } from '../../features/recommendations/screen';
import { routes } from '../../lib/routes';
import RecommendationsPage from '../../app/(product)/recommendations/page';
import { button, click, prepareDom, render, settle } from '../support/render';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
const redirect = vi.hoisted(() =>
  vi.fn((href: string) => {
    throw new Error(`redirect ${href}`);
  }),
);

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(nextSearch),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => routes.recommendations,
  redirect,
}));
vi.mock('@agentrail/web-auth', () => ({
  useSession: () => ({ user: { id: 'user' } }),
}));
vi.mock('../../lib/organization-context', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useOrganization: () => ({
    organization: { id: 'org' },
    workspace: { id: 'workspace', name: 'Northwind' },
    role: 'admin',
  }),
}));
vi.mock('../../lib/auth/use-api', () => ({ useApi: () => api }));
vi.mock('../../lib/auth/actions', () => ({ reauthenticate: vi.fn() }));
vi.mock('@agentrail/ui/components/sonner', () => ({ toast }));
vi.mock('../../features/tour/page-sample', () => ({
  PageSample: ({ children }: { children: React.ReactNode }) => children,
}));

const BASE = '/v1/workspaces/workspace/recommendations';
const SUMMARY_KEYS = recommendationSummarySchema.keyof().options;

type Request = {
  method: string;
  path: string;
  query: URLSearchParams;
  body: unknown;
};

// What the fake server holds and was asked, set by each test.
let nextSearch: string;
let store: RecommendationDetail[];
let requests: Request[];
let listFailure: ApiError | null;
let listHeld: Promise<void> | null;
let muteFailure: ApiError | null;
let copied: string[];

function summaryOf(item: RecommendationDetail) {
  return Object.fromEntries(
    SUMMARY_KEYS.flatMap((key) =>
      key in item ? [[key, Reflect.get(item, key)]] : [],
    ),
  );
}

// The server's list: search, then each facet counted under the other.
function listOf(query: URLSearchParams): RecommendationListResponse {
  const status = query.get('status');
  const stage = query.get('stage');
  const q = query.get('q')?.toLowerCase();
  const counts: RecommendationListResponse['counts'] = {
    status: { open: 0, fixed: 0, muted: 0 },
    stage: { find: 0, choose: 0, use: 0 },
  };
  const matching = store.filter((item) => {
    if (q && !`${item.headline} ${item.place}`.toLowerCase().includes(q))
      return false;
    const facet = item.stage === 'sign_up' ? 'use' : item.stage;
    const statusOk = status === null || item.status === status;
    const stageOk = stage === null || facet === stage;
    if (stageOk) counts.status[item.status] += 1;
    if (statusOk) counts.stage[facet] += 1;
    return statusOk && stageOk;
  });
  // Like the API: `hitRuns` only when the read opts in, summed over pairs.
  const withHits = query.get('includeHitRuns') === 'true';
  return {
    items: matching.map((item) => ({
      ...(summaryOf(item) as RecommendationListResponse['items'][number]),
      ...(withHits
        ? {
            hitRuns: {
              hit: item.pairs.reduce((sum, pair) => sum + pair.hit, 0),
              reached: item.pairs.reduce((sum, pair) => sum + pair.reached, 0),
            },
          }
        : {}),
    })),
    nextCursor: null,
    counts,
  };
}

async function api<T>(
  path: string,
  schema: z.ZodType<T>,
  options?: { method?: string; body?: unknown },
): Promise<T> {
  const url = new URL(path, 'https://api.example.com');
  const method = options?.method ?? 'GET';
  requests.push({
    method,
    path: url.pathname,
    query: url.searchParams,
    body: options?.body,
  });
  if (!url.pathname.startsWith(BASE))
    throw new Error(`Unexpected request ${path}`);
  const rest = url.pathname.slice(BASE.length);
  if (rest === '') {
    if (listHeld) await listHeld;
    if (listFailure) throw listFailure;
    return schema.parse(listOf(url.searchParams));
  }
  if (rest === '/badge')
    return schema.parse({
      open: store.filter((item) => item.status === 'open').length,
    });
  return schema.parse(recordAnswer(rest));
}

// One recommendation, or what its mute, unmute or Recheck answers.
function recordAnswer(rest: string): unknown {
  const [, id = '', action] = rest.split('/');
  const index = store.findIndex((item) => item.id === id);
  const found = store[index];
  if (!found) throw new ApiError(404, 'NOT_FOUND', 'No such recommendation.');
  if (action === 'recheck') return { testId: id, runs: 4 };
  if (action === 'mute' && muteFailure) throw muteFailure;
  if (action === 'mute' || action === 'unmute') {
    const changed: RecommendationDetail = {
      ...found,
      status: action === 'mute' ? 'muted' : 'open',
    };
    store[index] = changed;
    return changed;
  }
  return found;
}

// Northwind (fictional), labelled example.
function recommendation(
  overrides: Partial<RecommendationDetail> = {},
): RecommendationDetail {
  return {
    id: '01900000-0000-7000-8000-0000000000a1',
    status: 'open',
    cameBack: true,
    whatHappened: 'picked_a_competitor',
    failedAs: null,
    switched: true,
    cause: null,
    stage: 'choose',
    surface: 'docs',
    headline: 'Agents pick Postmark instead of Northwind',
    line: 'Asked to send a receipt email, agents read docs.example.com and chose Postmark.',
    affects: 'Affects Claude Code: 2 of 2 tries this week.',
    mutedReason: null,
    lastSeenAt: '2026-11-14T12:00:00.000Z',
    test: null,
    place: 'docs.example.com/email',
    daysSeen: 3,
    pairs: [
      {
        agentModelId: '01900000-0000-7000-8000-0000000000b1',
        name: 'Claude Code · Opus 5.5',
        reached: 2,
        hit: 2,
      },
      {
        agentModelId: '01900000-0000-7000-8000-0000000000b2',
        name: 'Codex · GPT-5.5',
        reached: 2,
        hit: 0,
      },
    ],
    choices: [{ product: 'Postmark', runs: 2 }],
    choseProduct: [
      {
        agentModelId: '01900000-0000-7000-8000-0000000000b1',
        name: 'Claude Code · Opus 5.5',
        runs: 2,
        chose: 0,
      },
    ],
    proof: null,
    runs: [
      {
        runId: '01900000-0000-7000-8000-0000000000c1',
        seq: 350,
        name: 'Claude Code · Opus 5.5',
      },
    ],
    prompt: 'Agents pick Postmark instead of Northwind\nFind why and fix it.',
    edit: null,
    newestTest: null,
    afterShipping: {
      placeChangedAt: '2026-11-10T00:00:00.000Z',
      pairs: [],
    },
    actions: { runTest: 4, addRuns: null, recheck: null },
    ...overrides,
  };
}

const postmark = recommendation();
const pool = recommendation({
  id: '01900000-0000-7000-8000-0000000000a2',
  whatHappened: 'blocked',
  cause: 'unhelpful_error',
  stage: 'sign_up',
  surface: 'cli',
  headline: 'Agents can’t create a runner pool with Northwind',
  affects: 'Affects Codex: 3 of 4 tries this week.',
  place: 'nw pool create',
  pairs: [
    {
      agentModelId: '01900000-0000-7000-8000-0000000000b2',
      name: 'Codex · GPT-5.5',
      reached: 4,
      hit: 3,
    },
  ],
  choices: [],
  choseProduct: [],
  runs: [],
  actions: { runTest: null, addRuns: null, recheck: 4 },
});
const fixedOne = recommendation({
  id: '01900000-0000-7000-8000-0000000000a3',
  status: 'fixed',
  headline: 'Agents can’t find the Northwind webhooks page',
  stage: 'find',
  place: 'docs.example.com/webhooks',
});
const mutedOne = recommendation({
  id: '01900000-0000-7000-8000-0000000000a4',
  status: 'muted',
  headline: 'Agents retry the Northwind login twice',
  stage: 'use',
  place: 'app.example.com/login',
});

beforeAll(() => {
  prepareDom();
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  nextSearch = '';
  window.history.replaceState(null, '', routes.recommendations);
  store = [postmark, pool, fixedOne, mutedOne].map((item) => ({ ...item }));
  requests = [];
  listFailure = null;
  listHeld = null;
  muteFailure = null;
  copied = [];
  toast.success.mockReset();
  toast.error.mockReset();
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: (value: string) => {
        copied.push(value);
        return Promise.resolve();
      },
    },
  });
});

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
});

function BadgeProbe() {
  return <output data-testid="badge">{useOpenRecommendationCount()}</output>;
}

async function show(search = '') {
  nextSearch = search;
  window.history.replaceState(
    null,
    '',
    search ? `${routes.recommendations}?${search}` : routes.recommendations,
  );
  const topBar = document.createElement('div');
  document.body.append(topBar);
  const view = await render(
    <TopBarActionsContext value={topBar}>
      <RecommendationsScreen />
      <BadgeProbe />
    </TopBarActionsContext>,
  );
  await settle();
  return { ...view, topBar };
}

const listReads = () =>
  requests.filter((one) => one.method === 'GET' && one.path === BASE);
const rows = () =>
  [...document.querySelectorAll('tbody tr')].map((row) => row.textContent);
const sheet = () => document.querySelector('[data-slot="sheet-content"]');
const page = () => {
  const found = document.querySelector('article');
  if (!(found instanceof HTMLElement)) throw new Error('no detail page');
  return found;
};
function section(title: string) {
  const heading = [...page().querySelectorAll('h3')].find(
    (one) => one.textContent === title,
  );
  const found = heading?.closest('section');
  if (!(found instanceof HTMLElement)) throw new Error(`no section ${title}`);
  return found;
}
const cells = (scope: HTMLElement) =>
  [...scope.querySelectorAll('tbody tr')].map((row) =>
    [...row.querySelectorAll('td')].map((cell) => cell.textContent),
  );
function rowButton(headline: string) {
  const found = [...document.querySelectorAll('tbody button')].find((one) =>
    one.textContent.startsWith(headline),
  );
  if (!(found instanceof HTMLElement)) throw new Error(`no row ${headline}`);
  return found;
}
const location = () => new URLSearchParams(window.location.search);

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    const descriptor = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    );
    descriptor?.set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await Promise.resolve();
  });
}

async function wait(ms: number) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
    await Promise.resolve();
  });
  await settle();
}

// A keyboard user's focus is on the trigger. Without it jsdom blurs the
// window when the menu takes focus, and Radix closes a menu on window blur.
async function openMenu(trigger: HTMLElement) {
  await act(async () => {
    trigger.focus();
    trigger.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
    await Promise.resolve();
  });
  await settle();
}

function menuItem(name: string) {
  return [...document.querySelectorAll('[role="menuitem"]')].find(
    (item) => item.textContent.trim() === name,
  );
}

async function choose(name: string) {
  const item = menuItem(name);
  if (!(item instanceof HTMLElement)) throw new Error(`no menu item ${name}`);
  await click(item);
  await settle();
}

// Fails if someone filters the list in the browser instead of sending the
// search to the server as `q`, drops the cause or who-it-affects from a
// row's sub-line, puts the stage word back on it, or stops asking for and showing the API's hit
// counts as Impact.
it('lists the server’s open problems and searches them on the server', async () => {
  const view = await show();
  expect(listReads()[0]?.query.get('status')).toBe('open');
  expect(listReads()[0]?.query.get('includeHitRuns')).toBe('true');
  expect(document.body.textContent).toContain(copy.heading.open);
  expect(rows()).toEqual([
    expect.stringContaining(
      'Picked a competitor · Affects Claude Code: 2 of 2 tries this week.',
    ),
    expect.stringContaining(
      'Unhelpful error · Affects Codex: 3 of 4 tries this week.',
    ),
  ]);
  expect(rows()[0]).not.toContain(copy.stages.choose);
  expect(rows()[1]).not.toContain(copy.stages.sign_up);
  expect(rows()[0]).toContain('Open');
  expect(rows()[0]).toContain('Nov 14');
  expect(rows()[0]).toContain('2 of 4runs chose a competitor');
  expect(rows()[1]).toContain('3 of 4runs hit it');

  const search = document.querySelector('input[type="search"]');
  if (!(search instanceof HTMLInputElement)) throw new Error('no search');
  expect(search.placeholder).toBe(copy.search);
  await type(search, 'pool');
  expect(listReads().some((one) => one.query.get('q') === 'pool')).toBe(false);
  await wait(300);
  expect(listReads().at(-1)?.query.get('q')).toBe('pool');
  expect(rows()).toEqual([expect.stringContaining(pool.headline)]);
  view.unmount();
});

// Fails if the filter sheet applies a choice before Show results, stops
// showing the server's per-option counts, or Reset no longer returns to Open
// and All stages.
it('filters by status and stage from the sheet with the server’s counts', async () => {
  const view = await show();
  await click(button(view.container, copy.filter));
  await settle();
  const drawer = sheet();
  if (!drawer) throw new Error('no filter sheet');
  const option = (label: string) =>
    [...drawer.querySelectorAll('label')].find((one) =>
      one.textContent.startsWith(label),
    );
  expect(option('Open')?.textContent).toBe('Open2');
  expect(option('Fixed')?.textContent).toBe('Fixed1');
  expect(option('Muted')?.textContent).toBe('Muted1');
  expect(option('Choose')?.textContent).toBe('Choose1');
  expect(option('Use')?.textContent).toBe('Use1');

  const radio = (label: string) => {
    const id = option(label)?.getAttribute('for') ?? '';
    const found = document.getElementById(id);
    if (!(found instanceof HTMLElement)) throw new Error(`no ${label}`);
    return found;
  };
  await click(radio('Fixed'));
  await click(radio('Find'));
  expect(location().get('status')).toBeNull();
  await click(button(drawer as HTMLElement, copy.showResults));
  await settle();
  expect(location().get('status')).toBe('fixed');
  expect(location().get('stage')).toBe('find');
  expect(listReads().at(-1)?.query.toString()).toBe(
    'status=fixed&stage=find&includeHitRuns=true',
  );
  expect(document.body.textContent).toContain(copy.heading.fixed);
  expect(rows()).toEqual([expect.stringContaining(fixedOne.headline)]);

  await click(button(view.container, `${copy.filter}, 2 filters on`));
  await settle();
  const reopened = sheet() as HTMLElement;
  await click(button(reopened, copy.reset));
  await click(button(reopened, copy.showResults));
  await settle();
  expect(location().get('status')).toBeNull();
  expect(location().get('stage')).toBeNull();
  expect(rows()).toHaveLength(2);
  view.unmount();
});

// Fails if a row stops opening the full-page detail at `?recommendation=<id>`,
// the pager stops stepping through the filtered list, the KPI strip, Chose
// instead or By agent lose the API's counts, an agent loses its logo or step
// link, the Fix prompt or Details stop showing the API's fields, the copy
// actions put the wrong text on the clipboard, the pager stops reading
// "1 of 2", focus stops moving to the headline and back to the row, or the
// breadcrumb stops going back to the list.
it('opens a row as a full page with pager, evidence, fix prompt and details', async () => {
  const view = await show();
  await click(rowButton(postmark.headline));
  await settle();
  expect(location().get('recommendation')).toBe(postmark.id);
  expect(sheet()).toBeNull();
  expect(document.querySelector('input[type="search"]')).toBeNull();
  const detail = page();
  expect(detail.querySelector('h2')?.textContent).toBe(postmark.headline);
  expect(document.activeElement).toBe(detail.querySelector('h2'));
  expect(detail.getAttribute('aria-busy')).toBe('false');
  expect(detail.querySelector('[data-slot="pager"]')?.textContent).toBe(
    '1 of 2',
  );
  expect(detail.textContent).toContain(postmark.line);
  const figures = [...detail.querySelectorAll('dl')][0]?.textContent;
  expect(figures).toBe(
    'Runs chose a competitor2 of 4Days seen3 of 7Last seenNov 14Agents1 of 2',
  );
  expect(section(copy.place).textContent).toBe(`Where${postmark.place}`);

  expect(cells(section(copy.choices))).toEqual([
    ['Postmark', '2 runs'],
    ['Your product', '0 of 2 runs'],
  ]);

  const byAgent = section(copy.byAgent);
  const agentRows = cells(byAgent);
  expect(agentRows).toEqual([
    [
      expect.stringContaining('Claude Code·Opus 5.5'),
      '2 of 2 runs',
      '0 of 2 runs',
      'step 350',
    ],
    [expect.stringContaining('Codex·GPT-5.5'), '0 of 2 runs', '—', ''],
  ]);
  for (const row of byAgent.querySelectorAll('tbody tr'))
    expect(row.querySelector('[data-slot="logo-mark"]')).not.toBeNull();
  const step = byAgent.querySelector('a[href*="/executions/"]');
  expect(step?.getAttribute('href')).toBe(
    routes.executionStep('01900000-0000-7000-8000-0000000000c1', 350),
  );

  expect(section(copy.fixPrompt).textContent).toContain('Find why and fix it.');
  const facts = section(copy.details).textContent;
  expect(facts).toContain('StatusOpen');
  expect(facts).toContain('StageChoose');
  expect(facts).toContain('TypePicked a competitor');
  expect(facts).toContain('SurfaceDocs');
  expect(facts).not.toContain(copy.detailCause);
  for (const gone of [
    'Run test',
    'Test a change',
    'Open a fix PR',
    'Coming soon',
    'Came back',
    'Switched',
    'Not tested',
    'Measured after you ship',
    'Runs behind it',
    copy.recheck,
  ])
    expect(detail.textContent).not.toContain(gone);

  expect(
    detail.querySelector(`[aria-label="${copy.position(1, 2)}"]`),
  ).not.toBeNull();
  const previous = button(detail, copy.previous) as HTMLButtonElement;
  expect(previous.disabled).toBe(true);
  await click(button(detail, copy.next));
  await settle();
  expect(location().get('recommendation')).toBe(pool.id);
  expect((button(page(), copy.next) as HTMLButtonElement).disabled).toBe(true);
  expect(section(copy.place).textContent).toBe('Wherenw pool create');
  expect(cells(section(copy.byAgent))).toEqual([
    [expect.stringContaining('Codex·GPT-5.5'), '3 of 4 runs', '—', ''],
  ]);
  expect(section(copy.details).textContent).toContain('CauseUnhelpful error');
  await click(button(page(), copy.recheck));
  await settle();
  expect(
    requests.some(
      (one) =>
        one.method === 'POST' && one.path === `${BASE}/${pool.id}/recheck`,
    ),
  ).toBe(true);
  expect(toast.success).toHaveBeenLastCalledWith(copy.recheckStarted(4));
  await click(button(page(), copy.previous));
  await settle();
  expect(location().get('recommendation')).toBe(postmark.id);

  await click(button(page(), copy.copyPrompt));
  await settle();
  expect(copied).toEqual([postmark.prompt]);
  expect(toast.success).toHaveBeenLastCalledWith(copy.copied);

  await openMenu(button(page(), copy.moreActions));
  expect(menuItem(copy.recheck)).toBeUndefined();
  await choose(copy.copyLink);
  expect(copied.at(-1)).toBe(
    `${window.location.origin}${routes.recommendation(postmark.id)}`,
  );
  expect(toast.success).toHaveBeenLastCalledWith(copy.linkCopied);

  await click(button(page(), copy.backToList));
  await settle();
  expect(location().get('recommendation')).toBeNull();
  expect(document.querySelector('article')).toBeNull();
  expect(rows()).toHaveLength(2);
  expect(document.activeElement).toBe(rowButton(postmark.headline));
  view.unmount();
});

// Fails if a request place stops showing its method apart from its host
// and path.
it('shows a request place with its host, method and path', async () => {
  store[0] = { ...postmark, place: 'POST api.example.com/emails' };
  const view = await show(`recommendation=${postmark.id}`);
  const where = section(copy.place);
  expect(where.querySelector('[data-slot="badge"]')?.textContent).toBe('POST');
  expect(where.textContent).toBe('Whereapi.example.comPOST/emails');
  view.unmount();
});

// Fails if a deep link to a recommendation outside the filtered list shows
// a pager that cannot step anywhere, or stops loading the recommendation.
it('opens a deep link outside the list without a pager', async () => {
  const view = await show(`recommendation=${mutedOne.id}`);
  expect(page().querySelector('h2')?.textContent).toBe(mutedOne.headline);
  expect(page().querySelector('[data-slot="pager"]')).toBeNull();
  expect(section(copy.details).textContent).toContain('StatusMuted');
  view.unmount();
});

// Fails if a failed detail read is still announced as loading.
it('marks a failed detail read as no longer busy', async () => {
  const view = await show(
    'recommendation=01900000-0000-7000-8000-0000000000ff',
  );
  expect(document.body.textContent).toContain(copy.error.detailTitle);
  expect(page().getAttribute('aria-busy')).toBe('false');
  view.unmount();
});

// Fails if a quiet problem's competitor bars divide its kept picks by a
// reached count of 0 (empty bars) or below the picks (past full).
it('scales competitor bars when reached falls below the kept picks', async () => {
  store[0] = {
    ...postmark,
    pairs: [
      {
        agentModelId: '01900000-0000-7000-8000-0000000000b1',
        name: 'Claude Code · Opus 5.5',
        reached: 0,
        hit: 0,
      },
    ],
    choices: [
      { product: 'Postmark', runs: 2 },
      { product: 'Mailgun', runs: 1 },
    ],
  };
  const view = await show(`recommendation=${postmark.id}`);
  const bars = [
    ...section(copy.choices).querySelectorAll<HTMLElement>(
      '[data-slot="progress-indicator"]',
    ),
  ].map((bar) => bar.style.transform);
  expect(bars.slice(0, 2)).toEqual(['translateX(-0%)', 'translateX(-50%)']);
  view.unmount();
});

// Fails if the list stops paging the server's rows, the footer stops naming
// the range, or the detail's pager counts the page instead of the whole
// filtered list.
it('pages the list and steps the detail through every row', async () => {
  store = Array.from({ length: 30 }, (_, index) =>
    recommendation({
      id: `01900000-0000-7000-8000-${String(index).padStart(12, '0')}`,
      headline: `Problem ${String(index + 1)}`,
    }),
  );
  const view = await show();
  expect(rows()).toHaveLength(25);
  const footer = view.container.querySelector('[data-slot="table-pagination"]');
  expect(footer?.textContent).toContain('1–25of30');
  await click(button(view.container, 'Go to next page'));
  await settle();
  expect(location().get('page')).toBe('2');
  expect(rows()).toHaveLength(5);
  await click(rowButton('Problem 27'));
  await settle();
  expect(
    page().querySelector(`[aria-label="${copy.position(27, 30)}"]`),
  ).not.toBeNull();
  view.unmount();
});

// Fails if Mute asks for a reason (a dialog, or a body with one), stops
// telling the person, or leaves the sidebar's open count stale; or if Unmute
// or Recheck stop reaching their routes.
it('mutes in one click, unmutes, and rechecks only when offered', async () => {
  const view = await show();
  expect(
    view.container.querySelector('[data-testid="badge"]')?.textContent,
  ).toBe('2');
  await openMenu(button(view.container, copy.rowActions(postmark.headline)));
  expect(menuItem(copy.recheck)).toBeUndefined();
  await choose(copy.mute);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  const mute = requests.find((one) => one.path.endsWith('/mute'));
  expect(mute?.method).toBe('POST');
  expect(mute?.body).toEqual({});
  expect(toast.success).toHaveBeenLastCalledWith(copy.muted);
  expect(rows()).toEqual([expect.stringContaining(pool.headline)]);
  expect(
    view.container.querySelector('[data-testid="badge"]')?.textContent,
  ).toBe('1');

  await openMenu(button(view.container, copy.rowActions(pool.headline)));
  await choose(copy.recheck);
  expect(
    requests.some(
      (one) => one.method === 'POST' && one.path.endsWith('/recheck'),
    ),
  ).toBe(true);
  expect(toast.success).toHaveBeenLastCalledWith(copy.recheckStarted(4));
  view.unmount();

  const muted = await show('status=muted');
  expect(rows()).toHaveLength(2);
  await openMenu(button(muted.container, copy.rowActions(postmark.headline)));
  await choose(copy.unmute);
  expect(
    requests.some(
      (one) => one.method === 'POST' && one.path.endsWith('/unmute'),
    ),
  ).toBe(true);
  expect(toast.success).toHaveBeenLastCalledWith(copy.unmuted);
  expect(
    muted.container.querySelector('[data-testid="badge"]')?.textContent,
  ).toBe('2');
  muted.unmount();
});

// Fails if a failed mute is swallowed instead of shown in a toast.
it('shows a failed mute in an error toast', async () => {
  const view = await show();
  muteFailure = new ApiError(403, 'FORBIDDEN', 'Sign in again to mute.');
  await openMenu(button(view.container, copy.rowActions(postmark.headline)));
  await choose(copy.mute);
  expect(toast.error).toHaveBeenLastCalledWith('Sign in again to mute.');
  expect(toast.success).not.toHaveBeenCalled();
  view.unmount();
});

// Fails if loading stops showing skeleton rows under the kept header, or the
// sentence never appears after a second.
it('shows skeleton rows while loading, and says so after a second', async () => {
  let release = () => undefined as void;
  listHeld = new Promise((resolve) => {
    release = resolve;
  });
  const view = await show();
  expect(document.querySelector('thead')?.textContent).toContain(
    copy.columns.problem,
  );
  const status = document.querySelector('tbody [role="status"]');
  expect(status?.className).toContain('sr-only');
  await wait(1_000);
  expect(
    document.querySelector('tbody [role="status"]')?.className,
  ).not.toContain('sr-only');
  expect(document.body.textContent).toContain(copy.loadingSlow);
  release();
  listHeld = null;
  await settle();
  expect(rows()).toHaveLength(2);
  view.unmount();
});

// Fails if an empty non-default status loses its own words or stops offering
// Clear filters to reset back to Open, or a filtered search fails to clear all
// active filters including status.
it('tells an empty status from filters that match nothing and clears status back to Open', async () => {
  store = store.filter((item) => item.status !== 'fixed');
  const empty = await show('status=fixed');
  expect(document.body.textContent).toContain(copy.empty.fixed);
  await click(button(empty.container, copy.clearFilters));
  await settle();
  expect(location().get('status')).toBeNull();
  expect(rows()).toHaveLength(2);
  empty.unmount();

  const filtered = await show('status=fixed&q=zzz&stage=find');
  expect(document.body.textContent).toContain(copy.filteredEmpty);
  await click(button(filtered.container, copy.clearFilters));
  await settle();
  expect(location().get('status')).toBeNull();
  expect(location().get('q')).toBeNull();
  expect(location().get('stage')).toBeNull();
  expect(rows()).toHaveLength(2);
  filtered.unmount();
});

// Fails if a failed read hides the API's reason or offers no way to retry.
it('shows a failed read with the API’s reason and Try again', async () => {
  listFailure = new ApiError(503, 'UNAVAILABLE', 'Recommendations are down.');
  const view = await show();
  expect(document.body.textContent).toContain('Recommendations are down.');
  listFailure = null;
  await click(button(view.container, copy.error.retry));
  await settle();
  expect(rows()).toHaveLength(2);
  view.unmount();
});

// Fails if an old link to the Product steps tab stops landing on Analytics ›
// Agent effort.
it.each(['steps', 'product-steps'])(
  'sends ?tab=%s to Analytics › Agent effort',
  async (tab) => {
    await expect(
      RecommendationsPage({ searchParams: Promise.resolve({ tab }) }),
    ).rejects.toThrow(`redirect ${routes.effortAnalytics}`);
  },
);
