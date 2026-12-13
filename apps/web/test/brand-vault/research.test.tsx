// @vitest-environment jsdom
import type { BrandVaultResearchResponse } from '@agentrail/contracts';
import {
  QueryClient,
  QueryClientProvider,
  notifyManager,
} from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { z } from 'zod';
import { useRequestVaultResearch } from '../../api/brand-vault/mutations';
import { useVaultResearch } from '../../api/brand-vault/queries';
import { vaultCopy as copy } from '../../features/brand-vault/copy';
import { ResearchStatus } from '../../features/brand-vault/research';

const OLD_RUN = '44444444-4444-4444-8444-444444444444';
const NEW_RUN = '55555555-5555-4555-8555-555555555555';
let newestRun: BrandVaultResearchResponse['newestRun'];
let couldNotRead: string[];
let researchPosts = 0;
let researchReads = 0;
let root: Root | undefined;
let client: QueryClient;
vi.mock('@agentrail/web-auth', () => ({
  useSession: () => ({ user: { id: 'priya' } }),
}));
vi.mock('../../lib/organization-context', () => ({
  useOrganization: () => ({
    organization: { id: 'mailer-org' },
    workspace: { id: 'mailer-workspace' },
    role: 'admin',
  }),
}));
vi.mock('../../lib/auth/use-api', () => ({ useApi: () => api }));
vi.mock('../../lib/auth/actions', () => ({ reauthenticate: vi.fn() }));
function api<T>(
  path: string,
  schema: z.ZodType<T>,
  options: { method?: string } = {},
): Promise<T> {
  if (!path.endsWith('/research'))
    return Promise.reject(new Error(`Unexpected fixture request ${path}`));
  if (options.method === 'POST') {
    researchPosts += 1;
    return Promise.resolve(schema.parse({ requested: true }));
  }
  researchReads += 1;
  return Promise.resolve(schema.parse({ newestRun, couldNotRead }));
}
function ResearchFixture() {
  const query = useVaultResearch();
  const request = useRequestVaultResearch();
  return (
    <>
      <button
        onClick={() => {
          if (!query.data)
            throw new Error('Research must be read before requesting');
          request.mutate({ baselineRunId: query.data.newestRun?.id ?? null });
        }}
      >
        Request fixture research
      </button>
      <ResearchStatus query={query} />
    </>
  );
}
async function flush() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}
async function poll() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5_000);
  });
  await flush();
}
async function render() {
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root?.render(
      <QueryClientProvider client={client}>
        <ResearchFixture />
      </QueryClientProvider>,
    ),
  );
  await flush();
}
async function requestResearch() {
  const button = document.querySelector('button');
  if (!button) throw new Error('Request button is missing');
  act(() => button.click());
  await flush();
}
function progressTitle() {
  return document.querySelector('[data-slot="alert-title"]')?.textContent;
}
beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  notifyManager.setScheduler(queueMicrotask);
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  couldNotRead = [];
  researchReads = 0;
  researchPosts = 0;
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  client.clear();
  document.body.replaceChildren();
  vi.useRealTimers();
});
// Fails if a confirmed publication stops observing before the worker inserts
// its run, or if the awaiting baseline is lost when Priya leaves the page.
it.each(['none', 'finished', 'running'] as const)(
  'keeps observing a queued request past the previous %s run and across remount',
  async (previous) => {
    newestRun =
      previous === 'none'
        ? null
        : { id: OLD_RUN, status: previous, failureCause: null };
    await render();
    await requestResearch();
    expect(progressTitle()).toBe(copy.awaitingResearch);
    const before = researchReads;
    await poll();
    expect(researchReads).toBeGreaterThan(before);
    expect(progressTitle()).toBe(copy.awaitingResearch);
    act(() => root?.unmount());
    root = undefined;
    await render();
    expect(progressTitle()).toBe(copy.awaitingResearch);
    newestRun = { id: NEW_RUN, status: 'running', failureCause: null };
    await poll();
    expect(progressTitle()).toBe(copy.running);
    const terminal = previous === 'running' ? 'failed' : 'finished';
    newestRun = {
      id: NEW_RUN,
      status: terminal,
      failureCause: terminal === 'failed' ? 'Research could not finish.' : null,
    };
    await poll();
    // A finished run says nothing more; a failed one says it failed.
    expect(progressTitle()).toBe(
      terminal === 'failed' ? copy.failed : undefined,
    );
    const finishedReads = researchReads;
    await poll();
    expect(researchReads).toBe(finishedReads);
    expect(researchPosts).toBe(1);
  },
);
// Fails if progress requires seeing running, or if finished→finished with a
// new id fails to refresh the vault for the published run.
it('observes a new run that finishes between polls and refreshes the completed snapshot consumers', async () => {
  newestRun = { id: OLD_RUN, status: 'finished', failureCause: null };
  await render();
  await requestResearch();
  expect(progressTitle()).toBe(copy.awaitingResearch);
  const completed = vi.spyOn(client, 'invalidateQueries');
  completed.mockClear();
  newestRun = { id: NEW_RUN, status: 'finished', failureCause: null };
  await poll();
  expect(progressTitle()).toBeUndefined();
  expect(completed.mock.calls.map(([filter]) => filter?.queryKey?.[5])).toEqual(
    expect.arrayContaining(['vault']),
  );
  const completedReads = researchReads;
  await poll();
  expect(researchReads).toBe(completedReads);
  expect(researchPosts).toBe(1);
});

// Fails if the banner interprets the API sentences as a page count, drops the
// halftone motif, breaks count/reason formatting, or hides an unmatched sentence.
it('lists unread research reasons under a static heading with halftone motif and fallback', async () => {
  newestRun = { id: OLD_RUN, status: 'finished', failureCause: null };
  couldNotRead = [
    '4 pages could not be read because they no longer exist.',
    '1 page could not be read because it needs a sign-in.',
    'The documentation sitemap returned an empty response.',
  ];
  await render();
  const summary = document.querySelector(
    `section[aria-label="${copy.unread}"]`,
  );
  expect(
    summary
      ?.querySelector('[data-slot="unread-halftone"]')
      ?.getAttribute('aria-hidden'),
  ).toBe('true');
  expect(summary?.querySelector('h3')?.textContent).toBe(
    'Pages research could not read',
  );
  const items = Array.from(summary?.querySelectorAll('li') ?? []);
  expect(items.map((item) => item.textContent)).toEqual(couldNotRead);
  expect(items[0]?.querySelector('span')?.textContent).toBe('4 pages');
  expect(items[1]?.querySelector('span')?.textContent).toBe('1 page');
  expect(items[2]?.querySelector('span')).toBeNull();
});
