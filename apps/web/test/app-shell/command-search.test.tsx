// @vitest-environment jsdom
import { act } from 'react';
import type { z } from 'zod';
import type {
  CurrentContextResponse,
  RecommendationSummary,
  WorkflowSummary,
} from '@agentrail/contracts';
import { SidebarProvider } from '@agentrail/ui/components/sidebar';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/errors';
import { CommandSearch } from '../../features/command-search/command-search';
import { commandSearchCopy as copy } from '../../features/command-search/copy';
import { workflowCopy } from '../../features/workflows/copy';
import { OrganizationContext } from '../../lib/organization-context';
import { routes } from '../../lib/routes';
import { prepareDom, render, settle } from '../support/render';

const push = vi.fn();
const searches: string[] = [];
const recommendationSearches: URLSearchParams[] = [];
let answer: (
  q: string,
) => Promise<{ items: WorkflowSummary[]; nextCursor: string | null }>;
let recommendationAnswer: (q: string) => Promise<unknown>;

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: vi.fn() }),
  usePathname: () => routes.analytics,
  useSearchParams: () => new URLSearchParams(),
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
vi.mock('../../features/tour/tour-context', () => ({
  useTour: () => ({ active: false }),
}));
vi.mock('../../lib/auth/use-api', () => ({ useApi: () => api }));

async function api<T>(path: string, schema: z.ZodType<T>): Promise<T> {
  const url = new URL(path, 'https://api.example.com');
  if (url.pathname === '/v1/workspaces/workspace/recommendations') {
    recommendationSearches.push(url.searchParams);
    return schema.parse(
      await recommendationAnswer(url.searchParams.get('q') ?? ''),
    );
  }
  if (url.pathname !== '/v1/workspaces/workspace/workflows')
    throw new Error(`Unexpected request ${path}`);
  const q = url.searchParams.get('q') ?? '';
  searches.push(q);
  return schema.parse({
    ...(await answer(q)),
    counts: {
      product: {},
      surface: {},
      lastAttempt: { done: 0, located: 0, stopped: 0, not_made: 0, none: 0 },
      status: { active: 0, paused: 0 },
    },
  });
}

const checkout: WorkflowSummary = {
  id: '0195b3c4-0000-7000-8000-0000000000a1',
  title: 'Check out a cart',
  productKey: 'example.com',
  capabilityKey: null,
  surface: null,
  currentVersion: null,
  lastAttempt: { result: 'stopped', stoppedBy: 'Card declined' },
  paused: false,
  scenarioCount: 2,
  signUp: null,
};

// Northwind (fictional), labelled example.
const pool: RecommendationSummary = {
  id: '0195b3c4-0000-7000-8000-0000000000b1',
  status: 'muted',
  cameBack: false,
  whatHappened: 'blocked',
  failedAs: null,
  switched: false,
  cause: null,
  stage: 'use',
  surface: 'cli',
  headline: 'Agents can’t create a runner pool',
  line: 'They stop at the create-pool step.',
  affects: 'Affects Codex: 3 of 4 tries this week.',
  mutedReason: null,
  lastSeenAt: '2026-11-14T12:00:00.000Z',
  test: null,
};

function recommendationList(items: RecommendationSummary[]) {
  return {
    items,
    nextCursor: null,
    counts: {
      status: { open: 0, fixed: 0, muted: items.length },
      stage: { find: 0, choose: 0, use: items.length },
    },
  };
}

beforeAll(() => {
  prepareDom();
  // jsdom has no layout, so the selected row cannot scroll into view.
  Element.prototype.scrollIntoView = () => undefined;
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  push.mockReset();
  searches.length = 0;
  recommendationSearches.length = 0;
  recommendationAnswer = (q) =>
    Promise.resolve(recommendationList(q === 'pool' ? [pool] : []));
  answer = (q) =>
    Promise.resolve({
      items: q === 'check' ? [checkout] : [],
      nextCursor: null,
    });
});

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
});

async function openPalette() {
  const view = await render(
    <SidebarProvider>
      <CommandSearch />
    </SidebarProvider>,
  );
  const trigger = view.container.querySelector('button');
  await act(async () => {
    trigger?.click();
    await Promise.resolve();
  });
  return view;
}

function field() {
  const input = document.querySelector('input[role="combobox"]');
  if (!(input instanceof HTMLInputElement)) throw new Error('no search field');
  return input;
}

async function type(value: string) {
  const input = field();
  await act(async () => {
    const descriptor = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    );
    if (!descriptor?.set) throw new Error('Native input setter missing');
    descriptor.set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await Promise.resolve();
  });
}

async function waitForSearch() {
  await act(async () => {
    vi.advanceTimersByTime(300);
    await Promise.resolve();
  });
  await settle();
}

const options = () =>
  [...document.querySelectorAll('[role="option"]')].map((option) =>
    option.textContent.trim(),
  );

// Fails if the palette loses its new placeholder, stops filtering pages as
// you type, or lists a hidden or removed page (Command centre) or MCP Hosting
// without its switch.
it('filters pages instantly and leaves hidden pages out', async () => {
  const view = await openPalette();
  expect(field().placeholder).toBe(copy.placeholder);
  await type('ana');
  expect(options()).toEqual([expect.stringContaining('Analytics')]);
  await type('pr checks');
  expect(options()).toEqual([]);
  await type('command centre');
  expect(options()).toEqual([]);
  await type('hosting');
  expect(options()).toEqual([]);
  await type('sources');
  expect(options()).toEqual([expect.stringContaining('Sources')]);
  view.unmount();
});

// Fails if workflows stop being searched on the server by `q`, lose their
// last-attempt status, or Enter stops opening the workflow's detail sheet.
it('searches workflows on the server and opens the chosen one', async () => {
  const view = await openPalette();
  await type('check');
  expect(document.body.textContent).toContain(copy.searchingWorkflows);
  expect(searches).toEqual([]);
  await waitForSearch();
  expect(searches).toEqual(['check']);
  expect(options()).toEqual([expect.stringContaining(checkout.title)]);
  expect(options()[0]).toContain(workflowCopy.lastAttempts.stopped);
  await act(async () => {
    field().dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
    await Promise.resolve();
  });
  expect(push).toHaveBeenCalledWith(routes.workflow(checkout.id));
  view.unmount();
});

// Fails if a search with no page or workflow match stops saying so.
it('says when nothing matches the search', async () => {
  const view = await openPalette();
  await type('zzz');
  await waitForSearch();
  expect(document.body.textContent).toContain(copy.noResults('zzz'));
  view.unmount();
});

// Fails if a failed workflow search hides the API's reason or offers no way
// to try again.
it('shows a failed workflow search inline with a retry', async () => {
  answer = () =>
    Promise.reject(new ApiError(503, 'unavailable', 'Search is down.'));
  const view = await openPalette();
  await type('check');
  await waitForSearch();
  expect(document.body.textContent).toContain('Search is down.');
  answer = () => Promise.resolve({ items: [checkout], nextCursor: null });
  const retry = [...document.querySelectorAll('button')].find(
    (button) => button.textContent === copy.retry,
  );
  await act(async () => {
    retry?.click();
    await Promise.resolve();
  });
  await settle();
  expect(options()).toEqual([expect.stringContaining(checkout.title)]);
  view.unmount();
});

// Fails if recommendations stop being searched on the server by `q` across
// every status, lose their status pill, or Enter stops opening the record in
// its side sheet on the Recommendations page.
it('searches recommendations on the server and opens the chosen one', async () => {
  const view = await openPalette();
  await type('pool');
  expect(document.body.textContent).toContain(copy.searchingRecommendations);
  await waitForSearch();
  expect(recommendationSearches.map((query) => query.toString())).toEqual([
    'q=pool',
  ]);
  expect(options()).toEqual([expect.stringContaining(pool.headline)]);
  expect(options()[0]).toContain('Muted');
  await act(async () => {
    field().dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
    await Promise.resolve();
  });
  expect(push).toHaveBeenCalledWith(routes.recommendation(pool.id));
  view.unmount();
});

// Fails if a failed recommendation search hides the API's reason or offers
// no way to try again.
it('shows a failed recommendation search inline with a retry', async () => {
  recommendationAnswer = () =>
    Promise.reject(
      new ApiError(503, 'unavailable', 'Recommendations are down.'),
    );
  const view = await openPalette();
  await type('pool');
  await waitForSearch();
  expect(document.body.textContent).toContain('Recommendations are down.');
  recommendationAnswer = () => Promise.resolve(recommendationList([pool]));
  const retry = [
    ...document.querySelectorAll<HTMLButtonElement>('[role="alert"] button'),
  ].find((button) => button.textContent === copy.retry);
  await act(async () => {
    retry?.click();
    await Promise.resolve();
  });
  await settle();
  expect(options()).toEqual([expect.stringContaining(pool.headline)]);
  view.unmount();
});

// Fails if CommandPalette ignores the viewer's role from OrganizationContext
// and still offers Admin-only destinations (Usage, API keys, Sources, Access)
// to a Member.
it('hides Admin-only destinations in the palette for Members', async () => {
  const memberContext: CurrentContextResponse = {
    organization: {
      id: '0195b3c4-0000-7000-8000-000000000001',
      name: 'Northwind',
    },
    role: 'member',
    journeyAlertEmails: false,
    capabilities: [],
    workspace: {
      id: '0195b3c4-0000-7000-8000-000000000002',
      orgId: '0195b3c4-0000-7000-8000-000000000001',
      name: 'Northwind',
      websiteUrl: 'https://northwind.example.com',
      normalizedDomain: 'northwind.example.com',
    },
    workspaces: {
      items: [
        {
          id: '0195b3c4-0000-7000-8000-000000000002',
          orgId: '0195b3c4-0000-7000-8000-000000000001',
          name: 'Northwind',
          websiteUrl: 'https://northwind.example.com',
          normalizedDomain: 'northwind.example.com',
        },
      ],
      nextCursor: null,
    },
  };
  const view = await render(
    <OrganizationContext.Provider value={memberContext}>
      <SidebarProvider>
        <CommandSearch />
      </SidebarProvider>
    </OrganizationContext.Provider>,
  );
  const trigger = view.container.querySelector('button');
  await act(async () => {
    trigger?.click();
    await Promise.resolve();
  });
  await settle();
  const labels = options();
  expect(labels.some((label) => label.includes('Usage'))).toBe(false);
  expect(labels.some((label) => label.includes('API keys'))).toBe(false);
  expect(labels.some((label) => label.includes('Sources'))).toBe(false);
  expect(labels.some((label) => label.includes('Access'))).toBe(false);
  expect(labels.some((label) => label.includes('Home'))).toBe(true);
  view.unmount();
});
