// @vitest-environment jsdom
import { useSyncExternalStore } from 'react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { z } from 'zod';
import type { SimulationExecution } from '@agentrail/contracts';
import { SessionReplayScreen } from '../../features/session-replay/screen';
import { button, prepareDom, render, settle } from '../support/render';

vi.mock('@agentrail/web-auth', () => ({
  useSession: () => ({ user: { id: 'user' } }),
}));
vi.mock('../../lib/organization-context', () => ({
  useOrganization: () => ({
    organization: { id: 'org' },
    workspace: { id: 'workspace' },
    role: 'member',
  }),
}));
vi.mock('../../lib/auth/use-api', () => ({ useApi: () => api }));
vi.mock('../../lib/auth/actions', () => ({ reauthenticate: vi.fn() }));
vi.mock('next/navigation', () => ({
  usePathname: () => '/session-replay',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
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

const RUN = '11111111-1111-4111-8111-111111111111';
// A run retried once: its second attempt kept the browser video, the third
// failed before the browser started.
const recorded: SimulationExecution = {
  runId: RUN,
  promptText: 'Sign up for Mailer and send a test email',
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
  state: 'ended',
  status: 'failed',
  startedAt: '2026-11-17T08:01:00.000Z',
  endedAt: '2026-11-17T08:09:00.000Z',
  recording: { attemptNumber: 2, durationMs: 95_000 },
  recordingSummary: {
    pageCount: 1,
    endedOn: 'northwind.example.com/domains',
    segments: [
      {
        label: 'Terminal',
        kind: 'terminal',
        durationSeconds: 15,
        share: 0.25,
        failed: false,
      },
      {
        label: 'northwind.example.com/domains',
        kind: 'browser',
        durationSeconds: 45,
        share: 0.75,
        failed: true,
      },
    ],
  },
};

let listed: SimulationExecution[];
let queries: URLSearchParams[];

function api<T>(path: string, schema: z.ZodType<T>): Promise<T> {
  const url = new URL(path, 'https://api.example.com');
  if (url.pathname === '/v1/workspaces/workspace/simulations') {
    queries.push(url.searchParams);
    return Promise.resolve(
      schema.parse({
        items: listed,
        total: listed.length,
        page: Number(url.searchParams.get('page')),
        pageSize: Number(url.searchParams.get('pageSize')),
      }),
    );
  }
  // The filter chips name an agent and model from this list.
  if (url.pathname.endsWith('/simulations/agent-models'))
    return Promise.resolve(schema.parse({ items: [] }));
  return Promise.reject(new Error(`unexpected ${path}`));
}

beforeAll(prepareDom);

let unmount: (() => void) | undefined;
beforeEach(() => {
  listed = [recorded];
  queries = [];
  window.history.replaceState(null, '', '/session-replay');
});
afterEach(() => {
  unmount?.();
  unmount = undefined;
});

// Fails if the list stops asking for recordings only, or a row opens the
// run without the recorded attempt, removes the agent mark, or a populated summary loses its timeline.
it('lists runs with a recording, each opening its recorded attempt', async () => {
  let container: HTMLElement;
  ({ container, unmount } = await render(<SessionReplayScreen />));
  await settle();

  expect(queries.at(-1)?.get('recording')).toBe('browser');
  expect(container.textContent).toContain('1 recording');
  const row = button(container, 'Sign up for Mailer and send a test email');
  expect(row.getAttribute('href')).toBe(`/session-replay/${RUN}?attempt=2`);
  const card = row.closest('li');
  expect(container.querySelector('table')).toBeNull();
  expect(card?.querySelector('[data-slot="logo-mark"]')).not.toBeNull();
  expect(card?.textContent).toContain('Failed');
  expect(card?.textContent).toContain(
    '1 page · ended on northwind.example.com/domains',
  );
  expect(row.lastElementChild?.textContent).toBe('Duration1:35');
  // Fails if timeline segments sit outside the card link (blocking click-to-open)
  // or become nested focusable links bloating keyboard Tab stops beyond one per card.
  const scene = card?.querySelector<HTMLElement>(
    '[aria-label="northwind.example.com/domains · 0:45 · Failed"]',
  );
  expect(scene?.tagName).toBe('SPAN');
  expect(scene?.tabIndex).toBe(-1);
  expect(scene?.closest('a')).toBe(row);
  expect(card?.querySelectorAll('a, button, [tabindex="0"]')).toHaveLength(1);
});

// Fails if an attempt with no end shows a made-up length, or a filtered
// empty list offers to run a workflow instead of clearing its filters.
it('shows no length for an attempt without one, and says why a list is empty', async () => {
  listed = [
    {
      ...recorded,
      recording: { attemptNumber: 2, durationMs: null },
      recordingSummary: null,
    },
  ];
  let container: HTMLElement;
  ({ container, unmount } = await render(<SessionReplayScreen />));
  await settle();
  const fallbackRow = button(
    container,
    'Sign up for Mailer and send a test email',
  ).closest('li');
  expect(fallbackRow?.querySelector('ol')).toBeNull();
  expect(fallbackRow?.textContent).not.toContain('Duration');
  unmount();

  listed = [];
  ({ container, unmount } = await render(<SessionReplayScreen />));
  await settle();
  expect(container.textContent).toContain('No recordings yet');
  expect(button(container, 'Run a workflow').getAttribute('href')).toBe(
    '/workflows',
  );
  unmount();

  window.history.replaceState(null, '', '/session-replay?status=failed');
  ({ container, unmount } = await render(<SessionReplayScreen />));
  await settle();
  expect(queries.at(-1)?.get('status')).toBe('failed');
  expect(container.textContent).toContain('No recordings match.');
  expect(button(container, 'Clear filters')).toBeTruthy();
});

// Fails if the list returns to a blank timeline for older recordings.
it('marks an unavailable timeline while still showing the known duration', async () => {
  listed = [{ ...recorded, recordingSummary: null }];
  let container: HTMLElement;
  ({ container, unmount } = await render(<SessionReplayScreen />));
  await settle();

  expect(container.textContent).toContain('Timeline unavailable');
  expect(container.textContent).toContain('Duration1:35');
});

// Fails if an interruption shares the danger bar of an agent failure.
it('marks the last scene of an interrupted attempt as a warning', async () => {
  listed = [{ ...recorded, status: 'interrupted' }];
  let container: HTMLElement;
  ({ container, unmount } = await render(<SessionReplayScreen />));
  await settle();

  const scene = container.querySelector(
    '[aria-label="northwind.example.com/domains · 0:45 · Recording interrupted"]',
  );
  expect(scene?.classList.contains('bg-[var(--dot-warning)]')).toBe(true);
  expect(scene?.classList.contains('bg-[var(--color-bg-danger-solid)]')).toBe(
    false,
  );
});
