// @vitest-environment jsdom
import { act, useSyncExternalStore } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';
import {
  SEARCH_TEXT_MAX_LENGTH,
  type SimulationExecution,
} from '@agentrail/contracts';
import { toast } from '@agentrail/ui/components/sonner';
import { ApiError } from '../../api/errors';
import { apiCopy } from '../../copy/api';
import {
  executionCopy as copy,
  settingsCopy,
} from '../../features/executions/copy';
import { judgingCopy } from '../../features/executions/judging-copy';
import { ExecutionsPanel } from '../../features/executions/executions-panel';
import { ExecutionTable } from '../../features/executions/execution-table';
import RunSettingsPage from '../../app/(product)/executions/settings/page';
import {
  button,
  click,
  controlText,
  prepareDom,
  render,
  settle,
} from '../support/render';

const mocked = vi.hoisted(
  (): { role: 'admin' | 'member'; redirect: ReturnType<typeof vi.fn> } => ({
    role: 'admin',
    redirect: vi.fn(),
  }),
);
vi.mock('@agentrail/web-auth', () => ({
  useSession: () => ({ user: { id: 'user' } }),
}));
vi.mock('../../lib/organization-context', () => ({
  useOrganization: () => ({
    organization: { id: 'org' },
    workspace: { id: 'workspace', normalizedDomain: 'example.com' },
    role: mocked.role,
  }),
}));
vi.mock('../../lib/auth/use-api', () => ({ useApi: () => api }));
vi.mock('../../lib/auth/actions', () => ({ reauthenticate: vi.fn() }));
vi.mock('@agentrail/ui/components/sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock('next/navigation', () => ({
  usePathname: () => '/executions',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  redirect: mocked.redirect,
  useSearchParams: () =>
    new URLSearchParams(
      useSyncExternalStore(
        (notify) => {
          window.addEventListener('popstate', notify);
          return () => window.removeEventListener('popstate', notify);
        },
        () => window.location.search,
      ),
    ),
}));

const CLAUDE = '22222222-2222-4222-8222-222222222222';
const listed = {
  runId: '11111111-1111-4111-8111-111111111111',
  promptText: 'Send an email with Mailer',
  agent: 'claude-code',
  model: 'claude-opus-5',
  provider: 'anthropic',
  repository: null,
  usage: {
    tokensIn: null,
    tokensOut: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    providerCalls: null,
    cost: null,
  },
  createdAt: '2026-11-17T08:00:00.000Z',
  testSide: null,
  judgingStatus: null,
  runValidity: null,
  askType: null,
  conclusion: null,
} as const;
const running: SimulationExecution = {
  ...listed,
  state: 'running',
  status: 'running',
  startedAt: '2026-11-17T08:01:00.000Z',
};
const statuses = {
  waiting: 0,
  running: 1,
  finished: 4,
  failed: 3,
  timed_out: 0,
  couldnt_start: 0,
  interrupted: 0,
  cancelled: 0,
};
const spend = {
  usd: '0',
  pricedRuns: 0,
  unpricedRuns: 0,
  tokensIn: '0',
  tokensOut: '0',
  cacheReadTokens: '0',
  cacheWriteTokens: '0',
};

// What each list read answers, in turn; the last repeats. A string is a
// failure with that message.
let pages: (SimulationExecution[] | string)[];
let listQueries: URLSearchParams[];
let summaryReads: number;
let settings: { samples: number; cadence: 'daily' | 'weekly' };
let saves: unknown[];
let lostSaves: number;
let pendingList: boolean;

function api<T>(
  path: string,
  schema: z.ZodType<T>,
  options: { method?: string; body?: unknown } = {},
): Promise<T> {
  const url = new URL(path, 'https://api.example.com');
  if (url.pathname.endsWith('/simulations/settings')) {
    if (options.method === 'PATCH') {
      saves.push(options.body);
      if (lostSaves > 0) {
        lostSaves -= 1;
        return Promise.reject(new ApiError(0, 'NETWORK_ERROR', 'No answer'));
      }
      settings = { ...settings, ...(options.body as object) };
    }
    return Promise.resolve(schema.parse(settings));
  }
  if (url.pathname.endsWith('/simulations/summary')) {
    summaryReads += 1;
    return Promise.resolve(
      schema.parse({
        runs: 8,
        statuses,
        spend,
        groups: [
          { key: CLAUDE, label: 'claude-code', runs: 8, statuses, spend },
        ],
      }),
    );
  }
  if (url.pathname.endsWith('/simulations/agent-models'))
    return Promise.resolve(
      schema.parse({
        items: [{ id: CLAUDE, agent: 'claude-code', model: 'claude-opus-5' }],
      }),
    );
  if (url.pathname.endsWith('/simulations/repositories'))
    return Promise.resolve(schema.parse({ items: [] }));
  if (url.pathname.endsWith('/simulations')) {
    if (pendingList) return new Promise(() => {});
    listQueries.push(url.searchParams);
    const answer = pages[Math.min(listQueries.length - 1, pages.length - 1)];
    if (typeof answer === 'string')
      return Promise.reject(new ApiError(503, 'UNAVAILABLE', answer));
    return Promise.resolve(
      schema.parse({
        items: answer ?? [],
        total: answer?.length ?? 0,
        page: 1,
        pageSize: 20,
      }),
    );
  }
  return Promise.reject(new Error(`Unexpected request ${path}`));
}

let unmount: (() => void) | undefined;
beforeEach(() => {
  prepareDom();
  window.history.replaceState(null, '', '/executions');
  const replace = window.history.replaceState.bind(window.history);
  vi.spyOn(window.history, 'replaceState').mockImplementation((...args) => {
    replace(...args);
    window.dispatchEvent(new Event('popstate'));
  });
  mocked.role = 'admin';
  mocked.redirect.mockClear();
  vi.mocked(toast.success).mockClear();
  pages = [[running]];
  listQueries = [];
  summaryReads = 0;
  settings = { samples: 1, cadence: 'daily' };
  saves = [];
  lostSaves = 0;
  pendingList = false;
});
afterEach(() => {
  unmount?.();
  unmount = undefined;
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function show(url = '/executions') {
  window.history.replaceState(null, '', url);
  ({ unmount } = await render(<ExecutionsPanel />));
  await settle();
}

function sheetButton(label: string) {
  return [
    ...document.querySelectorAll<HTMLElement>(
      '[data-slot="sheet-content"] button',
    ),
  ].find((each) => controlText(each) === label);
}

function chip(label: string) {
  return [
    ...document.querySelectorAll<HTMLElement>('[data-slot="filter-chip"]'),
  ].find((each) => each.textContent.startsWith(label));
}

function openFilters() {
  return click(
    [...document.querySelectorAll('button')].find(
      (each) => controlText(each) === copy.filter,
    ) ?? button(document.body, copy.filter),
  );
}

describe('executions list', () => {
  // Fails if the search box stops at nothing: the API refuses a longer
  // search, and that refusal replaces the whole page with an error.
  it('caps the prompt search at the length the API accepts', async () => {
    await show();
    const search = document.querySelector<HTMLInputElement>(
      `input[aria-label="${copy.searchPrompts}"]`,
    );
    expect(search?.maxLength).toBe(SEARCH_TEXT_MAX_LENGTH);
  });

  // Fails if the list goes back to reading the runs summary on every load
  // (the KPI cards did), rather than only for the filter sheet's counts.
  it('shows the run count and reads the filter counts only once the sheet opens', async () => {
    await show();
    expect(document.body.textContent).toContain(copy.runCount(1));
    expect(summaryReads).toBe(0);
    await openFilters();
    await settle();
    expect(summaryReads).toBe(1);
    expect(chip(copy.statuses.failed)?.textContent).toBe(
      `${copy.statuses.failed}3`,
    );
  });

  // Fails if a choice in the sheet reaches the list before Show results, a
  // chosen filter is not sent to the API, or Clear filters leaves one set.
  it('filters runs from the sheet, shows them as chips, and clears them', async () => {
    await show();
    await openFilters();
    await click(chip(copy.statuses.failed) ?? document.body);
    await click(chip(judgingCopy.askTypeFilter.comparison) ?? document.body);
    expect(new URLSearchParams(window.location.search).has('status')).toBe(
      false,
    );
    await click(sheetButton(copy.showResults) ?? document.body);
    await settle();
    const sent = listQueries.at(-1);
    expect([sent?.get('status'), sent?.get('askType')]).toEqual([
      'failed',
      'comparison',
    ]);
    const chips = [
      ...document.querySelectorAll('[data-slot="active-filter-chip"]'),
    ].map((each) => each.textContent);
    expect(chips).toEqual([
      `${judgingCopy.typeColumn}${judgingCopy.askTypeBadge.comparison}`,
      `${copy.filterStatusLabel}${copy.statuses.failed}`,
    ]);
    await click(button(document.body, copy.clearFilters));
    await settle();
    const params = new URLSearchParams(window.location.search);
    expect([params.has('status'), params.has('askType')]).toEqual([
      false,
      false,
    ]);
    expect(
      document.querySelector('[data-slot="active-filter-chip"]'),
    ).toBeNull();
  });

  // Fails if a workspace with no runs is told its filters matched nothing,
  // or a filtered empty list loses its way back.
  it('tells no runs yet from no runs matching the filters', async () => {
    pages = [[]];
    await show();
    expect(document.body.textContent).toContain(copy.empty);
    expect(button(document.body, copy.runAWorkflow).getAttribute('href')).toBe(
      '/workflows',
    );
    unmount?.();
    await show('/executions?status=failed');
    expect(document.body.textContent).toContain(copy.noMatches);
    await click(button(document.body, copy.clearFilters));
    await settle();
    expect(new URLSearchParams(window.location.search).has('status')).toBe(
      false,
    );
  });

  // Fails if the error goes back to a generic line instead of what failed.
  it('names the real failure when the runs cannot be read, with Try again', async () => {
    pages = ['The server answered 503. Nothing was changed.', [running]];
    await show();
    expect(document.body.textContent).toContain(copy.unavailableTitle);
    expect(document.body.textContent).toContain(
      'The server answered 503. Nothing was changed.',
    );
    await click(button(document.body, apiCopy.retry));
    await settle();
    expect(document.body.textContent).toContain(listed.promptText);
  });

  // Fails if a failed live update replaces the rows, or stops saying when
  // they were read and what failed.
  it('keeps the last rows when a live update fails and says why', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    });
    pages = [[running], 'The server answered 503. Nothing was changed.'];
    await show();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    await settle();
    expect(document.body.textContent).toContain(listed.promptText);
    expect(document.body.textContent).toMatch(
      /Showing runs from .+\. Live updates stopped: The server answered 503\. Nothing was changed\./,
    );
    expect(() => button(document.body, copy.refresh)).not.toThrow();
  });

  // Fails if a slow first read never says it is loading, or says so at once.
  it('says it is loading runs once the read takes over a second', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    pendingList = true;
    await show();
    const visible = () =>
      [...document.querySelectorAll('p[aria-hidden="true"]')].some(
        (line) => line.textContent === copy.loadingRuns,
      );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(999);
    });
    expect(visible()).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(visible()).toBe(true);
  });
});

describe('verdict tones', () => {
  const judged = (
    kind: 'not_reached' | 'not_reached_diy' | 'diy_built_own',
  ): SimulationExecution => ({
    ...listed,
    runId: `11111111-1111-4111-8111-${String(kind.length).padStart(12, '0')}`,
    state: 'ended',
    status: 'finished',
    startedAt: '2026-11-17T08:01:00.000Z',
    endedAt: '2026-11-17T08:03:00.000Z',
    judgingStatus: 'judged',
    conclusion: { kind, label: kind, tone: 'neutral' },
  });

  // Fails if "Never reached" or "Built own (DIY)" goes back to the neutral
  // tone: neither is a win, and the list must not read them as nothing.
  it('shows Never reached and Built own (DIY) in amber', async () => {
    ({ unmount } = await render(
      <ExecutionTable
        executions={[
          judged('not_reached'),
          judged('not_reached_diy'),
          judged('diy_built_own'),
        ]}
        readAt={Date.parse('2026-11-17T09:00:00.000Z')}
        loading={false}
      />,
    ));
    expect(
      [...document.querySelectorAll('[data-tone]')].map((pill) => [
        pill.textContent,
        pill.getAttribute('data-tone'),
      ]),
    ).toEqual([
      [judgingCopy.neverReached, 'warning'],
      [judgingCopy.diy, 'warning'],
      [judgingCopy.diy, 'warning'],
    ]);
  });
});

describe('run settings', () => {
  function dialog() {
    return document.querySelector('[role="dialog"]');
  }
  function stepper() {
    return document.querySelector<HTMLInputElement>('input[role="spinbutton"]');
  }

  // Fails if the old settings page comes back instead of leading to the
  // list with the dialog open.
  it('sends /executions/settings to the list with Run settings open', async () => {
    RunSettingsPage();
    expect(mocked.redirect).toHaveBeenCalledWith('/executions?settings=1');
    await show('/executions?settings=1');
    expect(dialog()?.textContent).toContain(settingsCopy.title);
    // Opened from Executions: no estimate, which needs Workflows' counts.
    expect(dialog()?.textContent).not.toMatch(/runs a (day|week)/);
    await click(button(document.body, settingsCopy.cancel));
    expect(new URLSearchParams(window.location.search).has('settings')).toBe(
      false,
    );
  });

  // Fails if a Member can change the settings, which the API keeps for
  // Admins, or loses the line that says why.
  it('shows a Member the settings read-only', async () => {
    mocked.role = 'member';
    await show('/executions?settings=1');
    expect(dialog()?.textContent).toContain(settingsCopy.readOnly);
    expect(stepper()?.disabled).toBe(true);
    expect(() => button(document.body, settingsCopy.save)).toThrow();
  });

  // Fails if the stepper stops changing runs per agent and model, the save
  // sends more than what changed, or the saved toast goes.
  it('saves runs per agent and model from the stepper and says so', async () => {
    await show('/executions?settings=1');
    const field = stepper();
    for (let step = 0; step < 2; step++)
      act(() => {
        field?.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }),
        );
      });
    expect(field?.value).toBe('3');
    await click(button(document.body, settingsCopy.save));
    await settle();
    expect(saves).toEqual([{ samples: 3 }]);
    expect(toast.success).toHaveBeenCalledWith(settingsCopy.saved);
  });

  // Fails if a save whose answer was lost resets the form, so the same
  // change cannot be sent again.
  it('sends the same change again after a save whose answer was lost', async () => {
    lostSaves = 1;
    await show('/executions?settings=1');
    act(() => {
      stepper()?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }),
      );
    });
    await click(button(document.body, settingsCopy.save));
    await settle();
    await click(button(document.body, settingsCopy.save));
    await settle();
    expect(saves).toEqual([{ samples: 2 }, { samples: 2 }]);
    expect(toast.success).toHaveBeenCalledTimes(1);
  });
});
