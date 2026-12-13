// @vitest-environment jsdom
import type { ReactNode } from 'react';
import type { z } from 'zod';
import type {
  ExecutionQuota,
  SettingsOverviewResponse,
} from '@agentrail/contracts';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { AppShell } from '../../components/layout/app-shell';
import { PageSample } from '../../features/tour/page-sample';
import { prepareDom, render, settle } from '../support/render';

// The old spotlight tour and its sample-data pages are off until the revamped
// tour replaces them. These tests hold the shell to that.

const requested: string[] = [];

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/journeys',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@agentrail/web-auth', () => ({
  useSession: () => ({ user: { id: 'user' } }),
}));
vi.mock('../../lib/organization-context', () => ({
  useOrganization: () => ({
    organization: { id: 'org', name: 'Northwind' },
    workspace: { id: 'workspace', name: 'Northwind' },
    role: 'admin',
  }),
}));
vi.mock('../../lib/auth/use-api', () => ({ useApi: () => api }));
// The parts of the frame with their own reads and tests stay out.
vi.mock('../../components/layout/app-sidebar', () => ({
  AppSidebar: () => null,
}));
vi.mock('../../features/ask-agentrail/ask-coon', () => ({
  AskCoon: () => null,
}));
vi.mock('../../features/ask-agentrail/chat-state', () => ({
  ChatProvider: ({ children }: { children: ReactNode }) => children,
  useChat: () => ({ open: false, canAsk: false }),
}));
vi.mock('../../features/execution-quota/quota-gauge', () => ({
  QuotaGauge: () => null,
}));
vi.mock('../../features/context/provider', () => ({
  ContextRefreshNotice: () => null,
}));

const quota: ExecutionQuota = {
  tier: 'free',
  used: 3,
  limit: 40,
  remaining: 37,
  resetsAt: '2026-12-01T00:00:00.000Z',
  bookingUrl: null,
  isCapped: false,
};

const setupDone: SettingsOverviewResponse = {
  members: { active: 3, pending: 0 },
  agents: { connected: 1 },
  sources: { total: 2, receiving: 2, awaitingFirstEvent: 0 },
  plugins: { total: 0 },
  feedback: { projects: 0 },
};

// The shell's own reads. A tour progress or sample-workspace read is not one.
const shellReads = new Set([
  '/v1/execution-quota',
  '/v1/workspaces/workspace/settings-overview',
  '/v1/workspaces/workspace/journey-alerts/badge',
]);

function api<T>(path: string, schema: z.ZodType<T>): Promise<T> {
  requested.push(path);
  if (path === '/v1/execution-quota')
    return Promise.resolve(schema.parse(quota));
  if (path === '/v1/workspaces/workspace/settings-overview')
    return Promise.resolve(schema.parse(setupDone));
  if (path === '/v1/workspaces/workspace/journey-alerts/badge')
    return Promise.resolve(schema.parse({ newStops: 0 }));
  return Promise.reject(new Error(`Unexpected request ${path}`));
}

beforeAll(prepareDom);

beforeEach(() => {
  requested.length = 0;
  // A wide screen: the only size the old tour ran on.
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: true,
    media: query,
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {
      return false;
    },
  }));
});

afterEach(() => {
  document.body.innerHTML = '';
});

// Fails if someone puts the old tour back in the shell: it reads the
// person's tour progress, then starts its spotlight and adds a Tour button.
it('never starts the old tour or reads tour progress in the shell', async () => {
  const view = await render(
    <AppShell>
      <p>Journeys page</p>
    </AppShell>,
  );
  await settle();
  expect(view.container.textContent).toContain('Journeys page');
  expect(requested.length).toBeGreaterThan(0);
  expect(requested.filter((path) => !shellReads.has(path))).toEqual([]);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.querySelector('[data-tour-replay]')).toBeNull();
  view.unmount();
});

// Fails if an empty page goes back to showing the made-up sample workspace,
// or to holding the page behind a loading block while a tour decides.
it('shows an empty page as itself, never sample data', async () => {
  const empty = await render(
    <PageSample empty pending={false} sample={<p>Kestrel sample</p>}>
      <p>No journeys yet</p>
    </PageSample>,
  );
  await settle();
  expect(empty.container.textContent).toBe('No journeys yet');
  expect(requested).toEqual([]);
  empty.unmount();

  const loading = await render(
    <PageSample empty={false} pending>
      <p>Journeys page</p>
    </PageSample>,
  );
  expect(loading.container.textContent).toBe('Journeys page');
  loading.unmount();
});
