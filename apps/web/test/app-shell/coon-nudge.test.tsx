// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { SettingsOverviewResponse } from '@agentrail/contracts';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { journeyAlertKeys } from '../../api/journey-alerts/keys';
import { settingsOverviewKeys } from '../../api/settings-overview/keys';
import { CoonNudge } from '../../features/ask-agentrail/coon-nudge';
import { contextCopy } from '../../features/context/copy';
import { routes } from '../../lib/routes';
import { button, click, prepareDom, settle } from '../support/render';

const copy = contextCopy.notices;

let pathname: string = routes.analytics;
const requested: string[] = [];
const ask = vi.fn();

vi.mock('next/navigation', () => ({
  usePathname: () => pathname,
}));
vi.mock('@agentrail/web-auth', () => ({
  useSession: () => ({ user: { id: 'user', firstName: 'Avery' } }),
}));
vi.mock('../../lib/organization-context', () => ({
  useOrganization: () => ({
    organization: { id: 'org' },
    workspace: { id: 'workspace', name: 'Northwind' },
    role: 'admin',
  }),
}));
vi.mock('../../lib/auth/use-api', () => ({ useApi: () => api }));
vi.mock('../../features/ask-agentrail/chat-state', () => ({
  useChat: () => ({
    canAsk: true,
    writing: false,
    asking: { isPending: false },
    ask,
  }),
}));

// Northwind: three alerts since the Admin last opened Alerts, and four
// sources added that never sent an event.
const overview: SettingsOverviewResponse = {
  members: { active: 3, pending: 0 },
  agents: { connected: 1 },
  sources: { total: 5, receiving: 1, awaitingFirstEvent: 4 },
  plugins: { total: 0 },
  feedback: { projects: 0 },
};

function api(path: string): Promise<never> {
  requested.push(path);
  return Promise.reject(new Error(`Unexpected request ${path}`));
}

beforeAll(prepareDom);

beforeEach(() => {
  pathname = routes.analytics;
  requested.length = 0;
  ask.mockReset();
  sessionStorage.clear();
});

afterEach(() => {
  document.body.innerHTML = '';
});

// Fails if a nudge fetches its signals, forgets a dismissal when chat closes,
// or appears over the alert detail that already handles the signal.
it('uses cached signals and remembers a dismissal across pages in the tab', async () => {
  const client = new QueryClient();
  const scope = { userId: 'user', orgId: 'org', workspaceId: 'workspace' };
  const badgeKey = journeyAlertKeys.badge(scope);
  client.setQueryData(badgeKey, { newStops: 3 });
  client.setQueryData(settingsOverviewKeys.all(scope), overview);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const launch = () => container.querySelector('button');
  const focusLauncher = () => launch()?.focus();
  const show = async (showNudge: boolean) => {
    act(() =>
      root.render(
        <QueryClientProvider client={client}>
          <button type="button">Open Coon</button>
          {showNudge ? <CoonNudge focusLauncher={focusLauncher} /> : null}
        </QueryClientProvider>,
      ),
    );
    await settle();
  };
  try {
    await show(true);
    expect(container.textContent).toContain('Hey Avery, fix this');
    expect(button(container, 'View alerts').getAttribute('href')).toBe(
      routes.alerts,
    );
    await click(button(container, 'Ask Coon to fix'));
    expect(ask).toHaveBeenCalledWith(copy.newAlertsQuestion, {
      newConversation: true,
      dock: true,
    });
    await show(false);
    await show(true);
    expect(container.textContent).toContain('Hey Avery, quick one');
    expect(button(container, 'Finish setup').getAttribute('href')).toBe(
      routes.sources,
    );
    await click(button(container, 'Dismiss Coon nudge'));
    expect(document.activeElement).toBe(launch());

    await show(false);
    pathname = routes.journeys;
    await show(true);
    expect(container.querySelector('section')).toBeNull();
    act(() => {
      client.setQueryData(badgeKey, { newStops: 4 });
    });
    await settle();
    expect(container.textContent).toContain(copy.newAlerts(4));

    pathname = `${routes.alerts}/example-stop`;
    await show(true);
    expect(container.querySelector('section')).toBeNull();
    expect(requested).toEqual([]);
  } finally {
    act(() => root.unmount());
    client.clear();
    container.remove();
  }
});
