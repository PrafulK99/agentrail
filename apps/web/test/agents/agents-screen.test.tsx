// @vitest-environment jsdom
import { apiCopy } from '../../copy/api';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@agentrail/ui/components/tooltip';
import type { z } from 'zod';
import type { ConnectedApp } from '@agentrail/contracts';
import { ApiError } from '../../api/errors';
import { agentsCopy } from '../../features/agents/copy';
import { AgentsScreen } from '../../features/agents/screen';

vi.mock('@agentrail/web-auth', () => ({
  useSession: () => ({ user: { id: 'user' } }),
}));
vi.mock('../../lib/organization-context', () => ({
  useOrganization: () => ({
    organization: { id: 'org' },
    workspace: { id: 'workspace' },
  }),
}));
vi.mock('../../lib/auth/use-api', () => ({ useApi: () => api }));
vi.mock('../../lib/auth/actions', () => ({ reauthenticate: vi.fn() }));
vi.mock('@agentrail/ui/components/sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const connection: ConnectedApp = {
  id: '11111111-1111-4111-8111-111111111111',
  appName: 'Claude Code',
  clientId: 'client_claude',
  interface: 'mcp',
  user: { id: '22222222-2222-4222-8222-222222222222', email: 'a@example.com' },
  firstUsedAt: '2026-10-01T10:00:00.000Z',
  lastUsedAt: '2026-10-02T10:00:00.000Z',
};

let requests: { path: string; method: string }[];
let connected: ConnectedApp[];
let agentAccessEnabled: boolean;
// Checking agent access again fails, as when the API is briefly down.
let agentAccessFails: boolean;
// The disconnect happens, but its reply never arrives.
let loseDisconnectReply: boolean;

// The API as the screen reaches it: the deployment's setup, the person's
// connections, and a disconnect that removes one.
function api<T>(
  path: string,
  schema: z.ZodType<T>,
  options: { method?: string } = {},
) {
  const method = options.method ?? 'GET';
  requests.push({ path, method });
  if (path === '/v1/agent-setup') {
    return Promise.resolve(
      schema.parse({
        mcpUrl: 'https://mcp.example.com/mcp',
        readOnlyMcpUrl: 'https://mcp.example.com/mcp/readonly',
        cliEnvironment: 'prod',
      }),
    );
  }
  if (path === '/v1/organizations/org/agent-access') {
    if (agentAccessFails) {
      return Promise.reject(
        new ApiError(
          503,
          'SERVICE_UNAVAILABLE',
          'Agent sign-in cannot be checked right now. Try again in a moment.',
        ),
      );
    }
    return Promise.resolve(schema.parse({ enabled: agentAccessEnabled }));
  }
  if (method === 'DELETE') {
    connected = connected.filter((one) => !path.endsWith(one.id));
    if (loseDisconnectReply) {
      return Promise.reject(
        new ApiError(0, 'UNCONFIRMED_RESPONSE', apiCopy.unconfirmed),
      );
    }
    return Promise.resolve(
      schema.parse({ disconnectedConnectedAppId: connection.id }),
    );
  }
  return Promise.resolve(schema.parse({ items: connected, nextCursor: null }));
}

let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;

async function renderScreen() {
  // A failed read is shown at once rather than retried.
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <AgentsScreen />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    await Promise.resolve();
  });
  await vi.waitFor(() =>
    expect(container.textContent).toContain(connection.appName),
  );
}

beforeEach(async () => {
  requests = [];
  connected = [connection];
  agentAccessEnabled = true;
  agentAccessFails = false;
  loseDisconnectReply = false;
  await renderScreen();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const listRequests = () =>
  requests.filter(
    (request) =>
      request.method === 'GET' && request.path.includes('/connected-apps'),
  );

function button(label: string) {
  const found = [...document.querySelectorAll('button')].find(
    (one) =>
      one.getAttribute('aria-label') === label || one.textContent === label,
  );
  if (!found) throw new Error(`No button "${label}"`);
  return found;
}

// Fails if someone drops `mine`: an Admin's own page would list everyone's
// connections, each with a Disconnect button.
it("lists only the person's own connections", () => {
  expect(listRequests().map((request) => request.path)).toEqual([
    '/v1/organizations/org/connected-apps?mine=true',
  ]);
});

// Fails if someone wires the row's button straight to the disconnect, or the
// list is not read again after it.
it('disconnects only once the person confirms, then reads the list again', async () => {
  await act(async () => {
    button(agentsCopy.disconnectApp('Claude Code')).click();
    await Promise.resolve();
  });
  expect(requests.some((request) => request.method === 'DELETE')).toBe(false);

  await act(async () => {
    const dialog = document.querySelector('[role="dialog"]');
    [...(dialog?.querySelectorAll('button') ?? [])]
      .find((one) => one.textContent === agentsCopy.disconnect)
      ?.click();
    await Promise.resolve();
  });

  await vi.waitFor(() =>
    expect(container.textContent).toContain(agentsCopy.noConnections),
  );
  expect(requests.filter((request) => request.method === 'DELETE')).toEqual([
    {
      path: `/v1/organizations/org/connected-apps/${connection.id}`,
      method: 'DELETE',
    },
  ]);
  expect(listRequests()).toHaveLength(2);
});

// Fails if someone keeps the dialog open on the error once the list shows the
// app is gone: confirming again could only fail with not found.
it('closes the dialog once the app has left the list, though the reply was lost', async () => {
  loseDisconnectReply = true;
  await act(async () => {
    button(agentsCopy.disconnectApp('Claude Code')).click();
    await Promise.resolve();
  });
  await act(async () => {
    const dialog = document.querySelector('[role="dialog"]');
    [...(dialog?.querySelectorAll('button') ?? [])]
      .find((one) => one.textContent === agentsCopy.disconnect)
      ?.click();
    await Promise.resolve();
  });

  await vi.waitFor(() =>
    expect(container.textContent).toContain(agentsCopy.noConnections),
  );
  await vi.waitFor(() =>
    expect(document.querySelector('[role="dialog"]')).toBeNull(),
  );
});

// Fails if someone drops the notice: with agent access off every agent is
// refused, and the page would still offer to connect one as if it worked.
it('says when the organization has turned agent access off', async () => {
  await vi.waitFor(() =>
    expect(requests.map((request) => request.path)).toContain(
      '/v1/organizations/org/agent-access',
    ),
  );
  expect(container.textContent).not.toContain(agentsCopy.accessOff);

  agentAccessEnabled = false;
  act(() => root.unmount());
  container.remove();
  await renderScreen();

  await vi.waitFor(() =>
    expect(container.textContent).toContain(agentsCopy.accessOff),
  );
});

// Fails if someone lets a failed re-check replace the warning: the page would
// go on showing how to connect, with nothing saying no agent can use it.
it('keeps the agent access warning when checking again fails', async () => {
  agentAccessEnabled = false;
  act(() => root.unmount());
  container.remove();
  await renderScreen();
  await vi.waitFor(() =>
    expect(container.textContent).toContain(agentsCopy.accessOff),
  );

  agentAccessFails = true;
  await act(async () => {
    await queryClient.refetchQueries({ queryKey: ['agent-access', 'access'] });
  });

  await vi.waitFor(() =>
    expect(container.textContent).toContain(agentsCopy.accessRefreshFailed),
  );
  expect(container.textContent).toContain(agentsCopy.accessOff);
});
