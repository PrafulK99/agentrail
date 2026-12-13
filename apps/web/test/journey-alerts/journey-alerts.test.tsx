// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type {
  JourneyAlertPeriod,
  JourneyAlertsResponse,
  JourneyAlertStopResponse,
} from '@agentrail/contracts';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest';
import {
  useJourneyAlerts,
  useJourneyAlertStop,
  useNewJourneyAlertStops,
} from '../../api/journey-alerts/queries';

type RequestMock = Mock<(...args: unknown[]) => unknown>;

// One alerts backend for both describes: each resets the fields it reads in
// its beforeEach.
const state: {
  workspaceId: string;
  period: JourneyAlertPeriod;
  stopId: string;
  list: RequestMock;
  getStop: RequestMock;
  badge: RequestMock;
  listStopJourneys: RequestMock;
} = vi.hoisted(() => ({
  workspaceId: 'ws-a',
  period: '7d',
  stopId: 'stop-1',
  list: vi.fn<(...args: unknown[]) => unknown>(),
  getStop: vi.fn<(...args: unknown[]) => unknown>(),
  badge: vi.fn<(...args: unknown[]) => unknown>(),
  listStopJourneys: vi.fn<(...args: unknown[]) => unknown>(),
}));
vi.mock('next/navigation', () => ({
  usePathname: () => '/alerts',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@agentrail/web-auth', () => ({
  useSession: () => ({ user: { id: 'user-1' } }),
}));
vi.mock('../../lib/auth/actions', () => ({
  reauthenticate: vi.fn(),
}));
vi.mock('../../lib/auth/use-api', () => ({
  useApi: () => vi.fn(),
}));
vi.mock('../../lib/organization-context', () => ({
  useOrganization: () => ({
    organization: { id: 'org-1', name: 'Example' },
    workspace: { id: 'ws-1', name: 'Example Workspace' },
  }),
}));
vi.mock('../../api/workspace-scope', () => ({
  useWorkspaceScope: () => ({
    api: vi.fn(),
    scope: {
      userId: 'user-1',
      orgId: 'org-1',
      workspaceId: state.workspaceId,
    },
    enabled: true,
  }),
}));
vi.mock('../../api/journey-alerts/requests', () => ({
  listJourneyAlerts: (...args: unknown[]): unknown => state.list(...args),
  getJourneyAlertStop: (...args: unknown[]): unknown => state.getStop(...args),
  getJourneyAlertsBadge: (...args: unknown[]): unknown => state.badge(...args),
  listJourneyAlertStopJourneys: (...args: unknown[]): unknown =>
    state.listStopJourneys(...args),
  listSlackAlertChannels: vi.fn(),
}));
describe('queries', () => {
  function makeAlerts(
    period: JourneyAlertPeriod,
    probes: number,
  ): JourneyAlertsResponse {
    return {
      period,
      jobs: [],
      outside: [],
      probes,
      newStops: 2,
      hasAnyStops: true,
      settlementWindowMinutes: 1440,
    };
  }

  function makeStop(stopId: string, stopped: number): JourneyAlertStopResponse {
    return {
      stopId,
      kind: 'outside',
      line: null,
      stepKey: null,
      stepTitle: null,
      surface: 'api',
      host: 'api.example.com',
      answer: '404',
      outsideBreakdown: null,
      firstSeenAt: '2026-11-20T00:00:00.000Z',
      stopped,
      agents: [],
      finishedAgents: null,
      proven: stopped,
      inferred: 0,
      recentJourney: null,
      replay: null,
    };
  }

  function AlertsHarness() {
    const query = useJourneyAlerts({
      period: state.period,
      tab: 'open',
      kind: undefined,
      q: '',
    });
    return (
      <output data-testid="alerts">
        {query.data
          ? `${query.data.period}:${String(query.data.probes)}:${String(query.isPlaceholderData)}`
          : 'loading'}
      </output>
    );
  }

  function StopHarness() {
    const query = useJourneyAlertStop(state.stopId, state.period);
    return (
      <output data-testid="stop">
        {query.data
          ? `${query.data.stopId}:${String(query.data.stopped)}`
          : 'loading'}
      </output>
    );
  }

  function BadgeHarness() {
    const count = useNewJourneyAlertStops(true);
    return <output data-testid="badge">{String(count ?? 'loading')}</output>;
  }

  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    state.workspaceId = 'ws-a';
    state.period = '7d';
    state.stopId = 'stop-1';
    state.list.mockReset();
    state.getStop.mockReset();
    state.badge.mockReset();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

  describe('journey-alerts queries', () => {
    // This test fails if someone removes workspace-scoped placeholderData from
    // useJourneyAlerts (blanking the screen on period switch) or replaces it with
    // unrestricted keepPreviousData (leaking one workspace's alerts into another).
    it('keeps alerts visible across period switches in the same workspace and clears across workspaces', async () => {
      state.list
        .mockResolvedValueOnce(makeAlerts('7d', 9))
        .mockImplementation(() => new Promise(() => {}));
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const render = () =>
        root.render(
          <QueryClientProvider client={client}>
            <AlertsHarness />
          </QueryClientProvider>,
        );

      await act(async () => {
        render();
        await flush();
      });
      await act(async () => {
        await flush();
      });
      expect(
        container.querySelector('[data-testid="alerts"]')?.textContent,
      ).toBe('7d:9:false');

      state.period = '30d';
      act(render);
      expect(
        container.querySelector('[data-testid="alerts"]')?.textContent,
      ).toBe('7d:9:true');

      state.workspaceId = 'ws-b';
      act(render);
      expect(
        container.querySelector('[data-testid="alerts"]')?.textContent,
      ).toBe('loading');
      client.clear();
    });

    // This test fails if useJourneyAlertStop blanks on period switch for the same
    // stop or leaks another stop's detail when clicking a different stop.
    it('keeps stop detail across period switches for the same stop and clears on stop change', async () => {
      state.getStop
        .mockResolvedValueOnce(makeStop('stop-1', 5))
        .mockImplementation(() => new Promise(() => {}));
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const render = () =>
        root.render(
          <QueryClientProvider client={client}>
            <StopHarness />
          </QueryClientProvider>,
        );

      await act(async () => {
        render();
        await flush();
      });
      await act(async () => {
        await flush();
      });
      expect(container.querySelector('[data-testid="stop"]')?.textContent).toBe(
        'stop-1:5',
      );

      state.period = '30d';
      act(render);
      expect(container.querySelector('[data-testid="stop"]')?.textContent).toBe(
        'stop-1:5',
      );

      state.stopId = 'stop-2';
      act(render);
      expect(container.querySelector('[data-testid="stop"]')?.textContent).toBe(
        'loading',
      );
      client.clear();
    });

    // This test fails if the sidebar badge goes back to calling listJourneyAlerts
    // (full period aggregation) instead of the lightweight badge endpoint.
    it('reads the sidebar badge via getJourneyAlertsBadge without calling listJourneyAlerts', async () => {
      state.badge.mockResolvedValueOnce({ newStops: 3 });
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });

      await act(async () => {
        root.render(
          <QueryClientProvider client={client}>
            <BadgeHarness />
          </QueryClientProvider>,
        );
        await flush();
      });
      await act(async () => {
        await flush();
      });

      expect(
        container.querySelector('[data-testid="badge"]')?.textContent,
      ).toBe('3');
      expect(state.badge).toHaveBeenCalledTimes(1);
      expect(state.list).not.toHaveBeenCalled();
      client.clear();
    });
  });
});
