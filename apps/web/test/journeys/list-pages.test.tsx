// @vitest-environment jsdom
import { ApiUrlContext } from '../../features/journeys/api-url';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  QueryClient,
  QueryClientProvider,
  focusManager,
  onlineManager,
  notifyManager,
} from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi, describe } from 'vitest';
import type { z } from 'zod';
import {
  JOURNEY_COUNT_CAP,
  JOURNEY_LOCATION_HEADER,
  type JourneyListResponse,
  type JourneySource,
  type JourneySourceCreated,
} from '@agentrail/contracts';
import { TooltipProvider } from '@agentrail/ui/components/tooltip';
import { ApiError } from '../../api/errors';
import { TopBarActionsContext } from '../../components/layout/top-bar-actions';
import { aboutLabel } from '../../copy/tooltips';
import { TourContext } from '../../features/tour/tour-context';
import { JourneysScreen } from '../../features/journeys/screen';
import { journeysCopy as copy } from '../../features/journeys/copy';
import { SourcesScreen } from '../../features/sources/screen';
import { button, click, prepareDom, render, settle } from '../support/render';
import { CreatedSourceDialog } from '../../features/journeys/created-source';

// Each describe answers reads with its own fake API and picks the viewer and
// their workspace; the mocks read whichever is current.
const mocked = vi.hoisted(
  (): { api: unknown; role: 'admin' | 'member'; domain: string } => ({
    api: undefined,
    role: 'member',
    domain: 'example.com',
  }),
);
vi.mock('@agentrail/web-auth', () => ({
  useSession: () => ({ user: { id: 'user' } }),
}));
vi.mock('../../lib/organization-context', () => ({
  useOrganization: () => ({
    organization: { id: 'org' },
    workspace: { id: 'workspace', normalizedDomain: mocked.domain },
    role: mocked.role,
  }),
}));
vi.mock('../../lib/auth/use-api', () => ({ useApi: () => mocked.api }));
vi.mock('../../lib/auth/actions', () => ({ reauthenticate: vi.fn() }));
vi.mock('next/navigation', () => ({
  usePathname: () => '/journeys',
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

describe('journeys list', () => {
  const at = '2026-11-04T00:00:00.000Z';
  let read: (
    page: number,
    signal: AbortSignal | undefined,
  ) => Promise<JourneyListResponse>;
  let reads: number[];
  // What each read of the list asked the API for, beyond its page.
  let asked: URLSearchParams[];
  let journeyReads: string[];
  let topBar: HTMLDivElement;
  let root: Root;
  let container: HTMLDivElement;
  let client: QueryClient;
  let pageSize: number;

  async function api<T>(
    path: string,
    schema: z.ZodType<T>,
    options?: {
      signal?: AbortSignal;
      headers?: Readonly<Record<string, string>>;
    },
  ): Promise<T> {
    if (path.includes('/journeys/')) {
      journeyReads.push(path);
      return schema.parse({
        representation: 'first',
        items: [],
        nextCursor: null,
        links: [],
        edges: [],
        ambiguities: [],
      });
    }
    const params = new URL(path, 'https://api.example.com').searchParams;
    const page = Number(params.get('page'));
    pageSize = Number(params.get('pageSize'));
    reads.push(page);
    asked.push(params);
    return schema.parse(
      asAnswered(
        await read(page, options?.signal),
        options?.headers?.[JOURNEY_LOCATION_HEADER] === 'true',
      ),
    );
  }

  // As the API answers: a row's location only for a reader that asked for it.
  function asAnswered(listed: JourneyListResponse, asked: boolean) {
    if (asked) return listed;
    return {
      ...listed,
      items: listed.items.map((item) => {
        const row = { ...item };
        delete row.location;
        return row;
      }),
    };
  }

  // Page `page` of `total` journeys, as many rows as that page holds.
  function answer(page: number, total = 75): JourneyListResponse {
    const rows = Math.max(0, Math.min(pageSize, total - (page - 1) * pageSize));
    return {
      items: Array.from({ length: rows }, (_, index) => ({
        id: `journey-${page}-${index}`,
        actor: {
          kind: 'agent',
          name: `Page ${page} actor ${index}`,
          basis: 'declared',
          signedIn: false,
        },
        harness: index === 0 ? 'Claude Code' : null,
        steps: 2,
        verified: 2,
        inferred: 0,
        ambiguous: 0,
        surfaces: [],
        entry: { surface: 'edge', kind: 'page', http: null },
        startedAt: at,
        endedAt: at,
        lastReceivedAt: at,
      })),
      total,
      page,
      pageSize,
    };
  }

  beforeEach(() => {
    mocked.api = api;
    mocked.role = 'member';
    mocked.domain = 'example.com';
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false,
      media: query,
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {
        return false;
      },
    }));
    notifyManager.setScheduler(queueMicrotask);
    reads = [];
    asked = [];
    journeyReads = [];
    topBar = document.createElement('div');
    document.body.append(topBar);
    pageSize = 25;
    read = (page) => Promise.resolve(answer(page));
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    window.history.replaceState(null, '', '/journeys?page=3');
  });

  afterEach(() => {
    act(() => root.unmount());
    client.clear();
    container.remove();
    topBar.remove();
    focusManager.setFocused(undefined);
    onlineManager.setOnline(true);
    notifyManager.setScheduler((callback) => setTimeout(callback, 0));
    vi.unstubAllGlobals();
  });

  async function interact(action: () => void) {
    await act(async () => {
      action();
      await Promise.resolve();
    });
  }

  async function show() {
    await interact(() => {
      root.render(
        <QueryClientProvider client={client}>
          <TopBarActionsContext value={topBar}>
            {/* A workspace past its product tour: an empty list is empty. */}
            <TourContext
              value={{
                active: false,
                replay: null,
                target: undefined,
                ended: true,
                settling: false,
                dismiss: () => undefined,
              }}
            >
              <TooltipProvider>
                <JourneysScreen />
              </TooltipProvider>
            </TourContext>
          </TopBarActionsContext>
        </QueryClientProvider>,
      );
    });
  }

  async function eventually(assertion: () => void) {
    await vi.waitFor(async () => {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      assertion();
    });
  }

  async function showResults() {
    const apply = [...document.querySelectorAll('button')].find(
      (item) => item.textContent === copy.showResults,
    );
    expect(apply).toBeDefined();
    await interact(() => {
      apply?.click();
    });
  }

  function button(label: string) {
    const result = container.querySelector<HTMLButtonElement>(
      `button[aria-label="${label}"]`,
    );
    expect(result, label).not.toBeNull();
    if (result === null) throw new Error(`Missing button: ${label}`);
    return result;
  }

  async function clickPage(label: string) {
    await interact(() => {
      button(label).click();
    });
    await show();
  }

  // Fails if a linked page is reached by reading the pages before it again,
  // or the range and total come from the rows read rather than the API's count.
  it.each([
    { total: 75, range: '51–75' },
    { total: 51, range: '51–51' },
  ])(
    'opens a linked page with one read and shows its range of $total',
    async ({ total, range }) => {
      read = (page) => Promise.resolve(answer(page, total));
      await show();
      await eventually(() =>
        expect(container.textContent).toContain('Page 3 actor 0'),
      );
      expect(button('Go to next page').disabled).toBe(true);
      const pagination = container.querySelector(
        'nav[aria-label="Pagination"]',
      );
      expect(pagination?.textContent).toContain(range);
      expect(pagination?.textContent).toContain(String(total));
      expect(reads).toEqual([3]);
    },
  );

  // Fails if a list past the cap offers a jump to a last page nobody knows, or
  // reads the pages before one a link names.
  it('opens a page past the count with one read when more journeys match than the cap', async () => {
    window.history.replaceState(null, '', '/journeys?page=300');
    read = (page) => Promise.resolve(answer(page, JOURNEY_COUNT_CAP + 1));
    await show();
    await eventually(() =>
      expect(container.textContent).toContain('Page 300 actor 0'),
    );
    const pagination = container.querySelector('nav[aria-label="Pagination"]');
    expect(pagination?.textContent).toContain('7,476–7,500of10,000+');
    expect(container.textContent).toContain('10,000+ journeys');
    expect(
      container.querySelector('[aria-label="Go to last page"]'),
    ).toBeNull();
    expect(reads).toEqual([300]);
    await clickPage('Go to next page');
    await eventually(() =>
      expect(container.textContent).toContain('Page 301 actor 0'),
    );
    expect(reads).toEqual([300, 301]);
  });

  // Fails if the list reads a journey's steps before its page is opened.
  it('opens a journey from the row without reading its steps', async () => {
    window.history.replaceState(null, '', '/journeys');
    await show();
    await eventually(() =>
      expect(container.textContent).toContain('Page 1 actor 0'),
    );
    const link = container.querySelector<HTMLAnchorElement>(
      'a[href^="/journeys/journey-1-0"]',
    );
    expect(link).not.toBeNull();
    expect(journeyReads).toEqual([]);
  });

  // Fails if a failed read of one page strands the table: another page must
  // still open with its own read.
  it('opens another page after a page failed to load', async () => {
    read = (page) =>
      page === 3
        ? Promise.reject(new ApiError(503, 'UNAVAILABLE', 'Try again later.'))
        : Promise.resolve(answer(page));
    await show();
    await eventually(() =>
      expect(container.textContent).toContain(copy.unavailable),
    );
    window.history.replaceState(null, '', '/journeys');
    await show();
    await eventually(() =>
      expect(container.textContent).toContain('Page 1 actor 0'),
    );
    expect(reads).toEqual([3, 1]);
  });

  // Fails if focus, reconnect or coming back to the list reads the page again
  // (every return would cost a count of the workspace's journeys), or Refresh
  // stops reading page one afresh.
  it('keeps the page on focus, reconnect and return until Refresh reads page one', async () => {
    await show();
    await eventually(() =>
      expect(container.textContent).toContain('Page 3 actor 0'),
    );
    await interact(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });
    await interact(() => {
      root.render(null);
    });
    await show();
    await eventually(() =>
      expect(container.textContent).toContain('Page 3 actor 0'),
    );
    expect(reads).toEqual([3]);
    const refresh = Array.from(topBar.querySelectorAll('button')).find(
      (item) => item.textContent === 'Refresh',
    );
    expect(refresh).toBeDefined();
    await interact(() => {
      refresh?.click();
    });
    await show();
    await eventually(() =>
      expect(container.textContent).toContain('Page 1 actor 0'),
    );
    expect(reads).toEqual([3, 1]);
  });

  it('applies a custom range through the day after its inclusive last day', async () => {
    window.history.replaceState(
      null,
      '',
      '/journeys?from=2026-11-01T00:00:00.000Z&to=2026-11-04T00:00:00.000Z',
    );
    await show();
    await eventually(() =>
      expect(container.textContent).toContain('Page 1 actor 0'),
    );
    await interact(() => {
      button(copy.filter).click();
    });
    const dates =
      document.querySelectorAll<HTMLInputElement>('input[type="date"]');
    expect(dates[0]?.value).toBe('2026-11-01');
    expect(dates[1]?.value).toBe('2026-11-03');
    await interact(() => {
      const through = dates[1];
      if (through === undefined) return;
      Reflect.set(HTMLInputElement.prototype, 'value', '2026-11-05', through);
      through.dispatchEvent(new Event('input', { bubbles: true }));
      through.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const held = new URLSearchParams(window.location.search);
    expect(held.get('to')).toBe('2026-11-04T00:00:00.000Z');
    await showResults();
    const params = new URLSearchParams(window.location.search);
    expect(params.get('from')).toBe('2026-11-01T00:00:00.000Z');
    expect(params.get('to')).toBe('2026-11-06T00:00:00.000Z');
  });

  // Fails if a link to a page past the last leaves the table on an empty
  // page: it moves to the last page the total holds.
  it('moves a link past the last page onto the last page', async () => {
    window.history.replaceState(null, '', '/journeys?page=3&pageSize=50');
    await show();
    await eventually(() =>
      expect(new URLSearchParams(window.location.search).get('page')).toBe('2'),
    );
    await show();
    await eventually(() =>
      expect(container.textContent).toContain('Page 2 actor 0'),
    );
    expect(reads).toEqual([3, 2]);
  });

  // The row names who walked it. The harness is on the journey page, so the
  // list does not add that name beside the actor.
  it('names who walked the journey and leaves the harness to its page', async () => {
    await show();
    await eventually(() =>
      expect(container.textContent).toContain('Page 3 actor 0'),
    );
    expect(container.textContent).not.toContain('Claude Code');
  });

  // Fails if the list stops asking where each journey came from (the API then
  // leaves it out and every row reads Not recorded), or the row drops the city,
  // the country's name or the credit DB-IP's data is licensed on.
  it('shows where each journey came from and credits DB-IP for it', async () => {
    window.history.replaceState(null, '', '/journeys');
    read = (page) => {
      const listed = answer(page, 2);
      return Promise.resolve({
        ...listed,
        items: listed.items.map((item, index) => ({
          ...item,
          location:
            index === 0
              ? {
                  country: 'US',
                  region: 'Washington',
                  city: 'Seattle',
                  source: 'dbip' as const,
                }
              : null,
        })),
      });
    };
    await show();
    await eventually(() =>
      expect(container.textContent).toContain('Page 1 actor 1'),
    );
    const [located, unlocated] = container.querySelectorAll('tbody tr');
    expect(located?.textContent).toContain('United States');
    expect(unlocated?.textContent).toContain(copy.locationNotRecorded);
    const country = [...(located?.querySelectorAll('span') ?? [])].find(
      (span) => span.textContent === 'United States',
    );
    expect(country?.getAttribute('title')).toBe(
      'Seattle, Washington, United States',
    );
    expect(country?.tabIndex).toBe(-1);
    // Supplemental location detail is exposed to keyboard/screen-reader focus
    // via the single row link's aria-describedby, and clicking Location activates
    // the row link while hover remains above TableRowLink for the tooltip.
    const rowLink = located?.querySelector<HTMLAnchorElement>('a[href]');
    const describedBy = rowLink?.getAttribute('aria-describedby');
    expect(
      describedBy ? document.getElementById(describedBy)?.textContent : null,
    ).toContain('Seattle, Washington, United States');
    const clicked = vi.fn((event: Event) => event.preventDefault());
    rowLink?.addEventListener('click', clicked);
    await interact(() => {
      country?.click();
    });
    expect(clicked).toHaveBeenCalledTimes(1);
    expect(
      container.querySelector('a[href="https://db-ip.com"]')?.textContent,
    ).toBe(copy.dbIpCredit);
  });

  // Fails if a quick view resets the receiving window/search/surfaces, retains
  // a stale page, or loses the list scope when a journey is opened.
  it.each([
    { label: 'All', who: 'all', evidence: null },
    { label: 'Agents', who: 'agent', evidence: null },
    {
      label: 'Uncertain links',
      who: 'person',
      evidence: 'has_inferred,has_ambiguous',
    },
  ])(
    'applies $label within the current list scope',
    async ({ label, who, evidence }) => {
      window.history.replaceState(
        null,
        '',
        '/journeys?q=codex&who=person&identity=declared&surface=mcp&from=2026-11-01T00%3A00%3A00.000Z&to=2026-11-04T00%3A00%3A00.000Z&evidence=all_proven&page=2&pageSize=50',
      );
      await show();
      await eventually(() =>
        expect(container.textContent).toContain('Page 2 actor 0'),
      );
      await interact(() => {
        button(copy.filter).click();
      });
      const view = [
        ...document.querySelectorAll<HTMLButtonElement>(
          '[aria-label="Journey views"] button',
        ),
      ].find((item) => item.textContent === label);
      expect(view).toBeDefined();
      await interact(() => {
        view?.click();
      });
      const held = new URLSearchParams(window.location.search);
      expect(held.get('who')).toBe('person');
      // Choosing a view only edits the drawer's copy. The page stays the one open.
      expect(held.get('page')).toBe('2');
      await showResults();
      await show();
      const filters = new URLSearchParams(window.location.search);
      expect(filters.get('q')).toBe('codex');
      expect(filters.get('identity')).toBe('declared');
      expect(filters.get('surface')).toBe('mcp');
      expect(filters.get('from')).toBe('2026-11-01T00:00:00.000Z');
      expect(filters.get('to')).toBe('2026-11-04T00:00:00.000Z');
      expect(filters.get('page')).toBeNull();
      expect(filters.get('pageSize')).toBe('50');
      expect(filters.get('who')).toBe(who);
      expect(filters.get('evidence')).toBe(evidence);
      await eventually(() =>
        expect(container.textContent).toContain('Page 1 actor 0'),
      );
      const link = container.querySelector<HTMLAnchorElement>(
        'a[href^="/journeys/"]',
      );
      expect(link).not.toBeNull();
      const back = new URL(
        link?.href ?? '',
        window.location.origin,
      ).searchParams.get('return');
      const returnFilters = new URL(back ?? '', window.location.origin)
        .searchParams;
      expect(Object.fromEntries(returnFilters)).toEqual(
        Object.fromEntries(filters),
      );
    },
  );

  // Fails if a custom evidence filter claims the Agents preset is selected,
  // which hides the fact that only a subset of agent journeys is in view.
  it('does not select a quick view for a custom agent evidence combination', async () => {
    window.history.replaceState(
      null,
      '',
      '/journeys?who=agent&evidence=has_ambiguous',
    );
    await show();
    await interact(() => {
      button(copy.filter).click();
    });
    const views = document.querySelector('[aria-label="Journey views"]');
    expect(
      views?.querySelector('[aria-pressed="true"], [aria-checked="true"]'),
    ).toBeNull();
  });

  function view(label: string) {
    return [
      ...document.querySelectorAll<HTMLButtonElement>(
        '[aria-label="Journey views"] button',
      ),
    ].find((item) => item.textContent === label);
  }

  function type(input: HTMLInputElement | undefined, value: string) {
    if (input === undefined) throw new Error('Missing field');
    Reflect.set(HTMLInputElement.prototype, 'value', value, input);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  // Fails if the list stops opening on Agents, All loses its own address
  // (`who=all`, which asks the API for everyone), the filters leave the right
  // edge drawer, Reset goes back to All, Show results drops the search, or an
  // impossible step range can still be shown.
  it('filters from a right sheet that opens on Agents and keeps All as who=all', async () => {
    window.history.replaceState(null, '', '/journeys');
    await show();
    await eventually(() =>
      expect(container.textContent).toContain('Page 1 actor 0'),
    );
    expect(asked.at(-1)?.get('who')).toBe('agent');
    await interact(() => {
      button(copy.filter).click();
    });
    const sheet = document.querySelector('[role="dialog"]');
    expect(sheet?.getAttribute('data-side')).toBe('right');
    expect(
      sheet?.querySelector('[data-slot="sheet-header"]')?.textContent,
    ).toContain(copy.filtersTitle);
    expect(view(copy.agentJourneys)?.dataset.state).toBe('on');
    await interact(() => {
      view(copy.allJourneys)?.click();
    });
    await showResults();
    await show();
    expect(new URLSearchParams(window.location.search).get('who')).toBe('all');
    await eventually(() => expect(asked.at(-1)?.get('who')).toBeNull());

    window.history.replaceState(null, '', '/journeys?who=all&q=claude');
    await show();
    await interact(() => {
      button(copy.filter).click();
    });
    expect(view(copy.allJourneys)?.dataset.state).toBe('on');
    const reset = [...document.querySelectorAll('button')].find(
      (item) => item.textContent === copy.resetFilters,
    );
    await interact(() => {
      reset?.click();
    });
    expect(view(copy.agentJourneys)?.dataset.state).toBe('on');
    const [fewest, most] = document.querySelectorAll<HTMLInputElement>(
      'input[type="number"]',
    );
    await interact(() => {
      type(fewest, '5');
      type(most, '2');
    });
    const apply = [...document.querySelectorAll('button')].find(
      (item) => item.textContent === copy.showResults,
    );
    expect(apply?.disabled).toBe(true);
    await interact(() => {
      type(most, '9');
    });
    expect(apply?.disabled).toBe(false);
    await showResults();
    const params = new URLSearchParams(window.location.search);
    expect(params.get('who')).toBe('agent');
    expect(params.get('q')).toBe('claude');
    expect(params.get('minSteps')).toBe('5');
    expect(params.get('maxSteps')).toBe('9');
  });

  // Fails if choosing Uncertain links after Crawlers keeps the crawler choice:
  // the list would show only uncertain crawler journeys, often none, though
  // the other views leave crawlers out.
  it('leaves crawlers out when Uncertain links is chosen after Crawlers', async () => {
    window.history.replaceState(null, '', '/journeys');
    await show();
    await interact(() => {
      button(copy.filter).click();
    });
    await interact(() => {
      view(copy.crawlerJourneys)?.click();
    });
    await interact(() => {
      view(copy.uncertainLinks)?.click();
    });
    expect(view(copy.uncertainLinks)?.dataset.state).toBe('on');
    expect(view(copy.crawlerJourneys)?.dataset.state).toBe('off');
    await showResults();
    const params = new URLSearchParams(window.location.search);
    expect(params.get('who')).toBeNull();
    expect(params.get('evidence')).toBe('has_inferred,has_ambiguous');
  });

  // Fails if a Member is offered a setup they cannot do, an Admin loses the
  // way to set up a source, or the Admin's empty state grows explainer text.
  it.each([
    { role: 'admin' as const, setup: true },
    { role: 'member' as const, setup: false },
  ])('says no journeys yet to an $role', async ({ role, setup }) => {
    mocked.role = role;
    window.history.replaceState(null, '', '/journeys');
    read = (page) => Promise.resolve(answer(page, 0));
    await show();
    await eventually(() => expect(container.textContent).toContain(copy.empty));
    const offered = [...container.querySelectorAll('button')].some(
      (item) => item.textContent === copy.emptySetup,
    );
    expect(offered).toBe(setup);
    expect(
      [...topBar.querySelectorAll('button')].some(
        (item) => item.textContent === copy.setupAction,
      ),
    ).toBe(setup);
    if (setup) expect(container.textContent).not.toContain(copy.emptyMember);
    else expect(container.textContent).toContain(copy.emptyMember);
    expect(container.querySelectorAll('a[href^="/journeys/"]')).toHaveLength(0);
  });

  // Fails if a failed list read gives the reader no way to read it again, or
  // Try again does not read the page again.
  it('reads the list again from its error', async () => {
    let failing = true;
    read = (page) =>
      failing
        ? Promise.reject(new ApiError(503, 'UNAVAILABLE', 'Try again later.'))
        : Promise.resolve(answer(page));
    await show();
    await eventually(() =>
      expect(container.textContent).toContain(copy.unavailable),
    );
    failing = false;
    const retry = [...container.querySelectorAll('button')].find(
      (item) => item.textContent === 'Try again',
    );
    expect(retry).toBeDefined();
    await interact(() => {
      retry?.click();
    });
    await eventually(() =>
      expect(container.textContent).toContain('Page 3 actor 0'),
    );
    expect(reads).toEqual([3, 3]);
  });

  // Fails if step linkage reverts to a single horizontal bar, exceeds the 12-pill
  // cap, or restores bordered square boxes around Touched surface icons.
  it('renders vertical step-linkage capsule pills capped at 12 and unboxed surface icons', async () => {
    read = () =>
      Promise.resolve({
        items: [
          {
            id: 'journey-exact',
            actor: {
              kind: 'agent',
              name: 'Codex',
              basis: 'declared',
              signedIn: false,
            },
            harness: null,
            steps: 6,
            verified: 4,
            inferred: 1,
            ambiguous: 1,
            surfaces: ['edge', 'mcp'],
            entry: { surface: 'edge', kind: 'page', http: null },
            startedAt: at,
            endedAt: at,
            lastReceivedAt: at,
          },
          {
            id: 'journey-capped',
            actor: {
              kind: 'agent',
              name: 'Claude',
              basis: 'verified',
              signedIn: false,
            },
            harness: null,
            steps: 20,
            verified: 18,
            inferred: 1,
            ambiguous: 1,
            surfaces: ['http'],
            entry: { surface: 'http', kind: 'request', http: null },
            startedAt: at,
            endedAt: at,
            lastReceivedAt: at,
          },
        ],
        total: 2,
        page: 1,
        pageSize: 25,
      });
    await show();
    const rows = [...container.querySelectorAll('tbody tr')];
    const exactPills = [
      ...(rows[0]?.querySelectorAll(
        '[data-slot="step-link-pills"] [data-part]',
      ) ?? []),
    ].map((node) => node.getAttribute('data-part'));
    expect(exactPills).toEqual([
      'proven',
      'proven',
      'proven',
      'proven',
      'inferred',
      'ambiguous',
    ]);
    const cappedPills = [
      ...(rows[1]?.querySelectorAll(
        '[data-slot="step-link-pills"] [data-part]',
      ) ?? []),
    ].map((node) => node.getAttribute('data-part'));
    expect(cappedPills).toHaveLength(12);
    expect(cappedPills).toContain('proven');
    expect(cappedPills).toContain('inferred');
    expect(cappedPills).toContain('ambiguous');
    const surfaceMark = rows[0]?.querySelector(
      `span[aria-label="${copy.surfaceLabel('edge')}"]`,
    );
    expect(surfaceMark).not.toBeNull();
    expect(surfaceMark?.className).not.toContain('border ');
    // Each journey row has a single keyboard tab-stop (the row link) so Tab
    // moves one row at a time rather than stepping through location/surface icons.
    expect(rows[0]?.querySelectorAll('a, button, [tabindex="0"]')).toHaveLength(
      1,
    );
  });
});

describe('sources: browser-only notice', () => {
  const at = '2026-11-14T09:00:00.000Z';
  let listed: { items: JourneySource[]; nextCursor: string | null };

  function api<T>(_path: string, schema: z.ZodType<T>): Promise<T> {
    return Promise.resolve(schema.parse(listed));
  }

  function source(
    kind: JourneySource['kind'],
    lastSeenAt: string | null,
  ): JourneySource {
    return {
      id: `00000000-0000-4000-8000-00000000000${kind === 'browser' ? 1 : 2}`,
      kind,
      label: `acme.example ${kind}`,
      hint: 'dEfG',
      surfaces: [],
      createdAt: at,
      lastSeenAt,
      publicKey:
        kind === 'browser' ? 'ajp_3fJ9sQ2xLk8mN0pR7tV1wY4zA6bCdEfG' : null,
    };
  }

  let page: Awaited<ReturnType<typeof render>> | undefined;

  async function show(
    items: JourneySource[],
    nextCursor: string | null = null,
  ) {
    listed = { items, nextCursor };
    page = await render(<SourcesScreen />);
    await settle();
    return page.container;
  }

  const addEdgeButton = (container: HTMLElement) =>
    [...container.querySelectorAll('button')].find(
      (one) => one.textContent.trim() === copy.addEdge,
    );

  beforeEach(() => {
    mocked.api = api;
    mocked.role = 'admin';
    mocked.domain = 'acme.example';
    prepareDom();
  });

  afterEach(() => {
    page?.unmount();
    page = undefined;
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  // Fails if someone drops the notice from Settings · Journeys, keeps it once
  // an edge has sent events, says it of a list that is only partly read (a
  // page not read yet may hold the edge), or offers a second source while one
  // is listed and still waiting for its first event.
  it.each([
    [
      'is shown, with Add the edge, when only the browser script is listed',
      [source('browser', at)],
      null,
      { notice: true, add: true },
    ],
    [
      'is shown without Add the edge while an edge waits for its first event',
      [source('browser', at), source('edge', null)],
      null,
      { notice: true, add: false },
    ],
    [
      'is not shown once an edge has sent events too',
      [source('browser', at), source('edge', at)],
      null,
      { notice: false, add: false },
    ],
    [
      'is not shown while more sources are still unread',
      [source('browser', at)],
      'next-page',
      { notice: false, add: false },
    ],
  ] as const)(
    'the browser-only notice %s',
    async (_case, items, nextCursor, expected) => {
      const container = await show([...items], nextCursor);

      const text = container.textContent;
      expect(text).toContain(items[0].label);
      expect(text.includes(copy.browserOnlyTitle)).toBe(expected.notice);
      expect(addEdgeButton(container) !== undefined).toBe(expected.add);
    },
  );

  // Fails if someone wires the notice's button to the chooser or to another
  // kind of source.
  it('opens the edge’s own naming dialog from the notice', async () => {
    const container = await show([source('browser', at)]);

    await click(button(container, copy.addEdge));

    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain(copy.createEdgeTitle);
  });

  // Fails if the dialog opens on its title's info tip, showing the tooltip
  // and spending the first Escape on it, or if a tap no longer opens it.
  it('opens the naming dialog on its name, with the title tip shut until tapped', async () => {
    const container = await show([source('browser', at)]);

    await click(button(container, copy.addEdge));

    const dialog = document.body.querySelector('[role="dialog"]');
    expect(document.activeElement?.id).toBe('journey-source-name');
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    const tip = dialog?.querySelector<HTMLButtonElement>(
      `button[aria-label="${aboutLabel(copy.createEdgeTitle)}"]`,
    );
    if (!tip) throw new Error('No edge source tip');
    await click(tip);
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain(
      copy.createEdgeDescription,
    );
  });

  // Fails if someone sends focus to Add source when the dialog the notice
  // opened is cancelled: the button that opened it is still on the page.
  it('returns focus to the notice’s button when its dialog is cancelled', async () => {
    const container = await show([source('browser', at)]);
    await click(button(container, copy.addEdge));

    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]');
    if (dialog === null) throw new Error('no dialog');
    await click(button(dialog, copy.cancel));
    // The dialog hands focus back on a timer once it has left the page.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(addEdgeButton(container));
  });
});

describe('sources: a new server source', () => {
  const SECRET = 'ajs_3fJ9sQ2xLk8mN0pR7tV1wY4zA6bCdEfG';
  const HASH_KEY = 'ajh_9sQ2xLk8mN0pR7tV1wY4zA6bCdEfG3fJ';

  function created(kind: JourneySourceCreated['kind']): JourneySourceCreated {
    return {
      id: '00000000-0000-4000-8000-000000000009',
      kind,
      label: 'acme.example servers',
      hint: 'dEfG',
      surfaces: [],
      createdAt: '2026-11-12T09:00:00.000Z',
      lastSeenAt: null,
      publicKey: null,
      payloadCapture: false,
      secret: SECRET,
      hashKey: HASH_KEY,
    };
  }

  let page: Awaited<ReturnType<typeof render>> | undefined;

  beforeEach(() => {
    mocked.api = undefined;
    mocked.role = 'admin';
    mocked.domain = 'acme.example';
    prepareDom();
  });

  afterEach(() => {
    page?.unmount();
    page = undefined;
    vi.unstubAllEnvs();
  });

  // Fails if someone shows a new server source the edge's instructions (both
  // carry a secret and a hash key), so an Admin is handed a Cloudflare Worker
  // for a backend, or drops the collector endpoint or a backend SDK from it.
  it('shows a server source its secret, hash key, endpoint and the backend SDKs', async () => {
    page = await render(
      <ApiUrlContext.Provider value="https://api.acme.example/v1">
        <CreatedSourceDialog
          source={created('node')}
          onClose={() => {}}
          restoreFocus={() => {}}
        />
      </ApiUrlContext.Provider>,
    );
    const shown = document.body.textContent;
    expect(shown).toContain('Your servers’ secret and hash key');
    expect(shown).toContain(SECRET);
    expect(shown).toContain(`AGENTRAIL_HASH_KEY=${HASH_KEY}`);
    expect(shown).toContain('https://api.acme.example/ingest/otlp');
    expect(shown).not.toContain('Cloudflare Worker');
    expect(shown).toContain('npm install agentrail-node');
    const tabs = [...document.body.querySelectorAll('[role="tab"]')].map(
      (tab) => tab.textContent,
    );
    expect(tabs).toEqual(['Node', 'Go', 'Python']);
  });

  // Fails if someone sends an edge source down the server branch, or drops
  // Vercel from the platforms a new edge is shown how to install on.
  it('still shows an edge source its Cloudflare Worker, with Vercel beside it', async () => {
    page = await render(
      <ApiUrlContext.Provider value="https://api.acme.example/v1">
        <CreatedSourceDialog
          source={created('edge')}
          onClose={() => {}}
          restoreFocus={() => {}}
        />
      </ApiUrlContext.Provider>,
    );
    const shown = document.body.textContent;
    expect(shown).toContain('Cloudflare Worker');
    expect(shown).not.toContain('/ingest/otlp');
    const tabs = [...document.body.querySelectorAll('[role="tab"]')].map(
      (tab) => tab.textContent,
    );
    expect(tabs).toEqual(['Cloudflare Workers', 'Vercel']);
  });
});
