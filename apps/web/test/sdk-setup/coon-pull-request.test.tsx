// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import type { z } from 'zod';
import { ApiError } from '../../api/errors';
import { AskCoonForPullRequest } from '../../features/sdk-install/coon-pull-request';
import { sdkCopy } from '../../features/sdk-install/copy';
import { routes } from '../../lib/routes';
import { TourRequestContext } from '../../lib/tour-request-context';

vi.mock('@agentrail/web-auth', () => ({
  useSession: () => ({ user: { id: 'user' } }),
}));
vi.mock('../../lib/organization-context', () => ({
  useOrganization: () => ({
    organization: { id: 'org' },
    workspace: { id: 'workspace' },
    role: 'admin',
  }),
}));
vi.mock('../../lib/auth/use-api', () => ({ useApi: () => api }));
// A tooltip opens only under a pointer; its words are what is checked here.
vi.mock('@agentrail/ui/components/button-tooltip', () => ({
  ButtonTooltip: ({
    tooltip,
    children,
  }: {
    tooltip: string;
    children: React.ReactNode;
  }) => (
    <button type="button" disabled data-tooltip={tooltip}>
      {children}
    </button>
  ),
}));

let availability: () => unknown;
let asked = 0;

// Answers as the transport does: parsed by the request's schema, or refused.
async function api<T>(path: string, schema: z.ZodType<T>): Promise<T> {
  if (path !== '/v1/workspaces/workspace/sdk-setup/availability')
    throw new Error(`Unexpected request ${path}`);
  asked += 1;
  return schema.parse(await availability());
}

let root: Root;
let container: HTMLDivElement;

async function mount(inTour = false) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <TourRequestContext.Provider value={inTour}>
          <AskCoonForPullRequest />
        </TourRequestContext.Provider>
      </QueryClientProvider>,
    );
    await Promise.resolve();
  });
}

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  asked = 0;
});

const tooltip = () =>
  container.querySelector('button')?.getAttribute('data-tooltip');

// Fails if someone reads a failed check as "not available": the button
// would say setup is coming when it may already be on.
it('a failed availability check is said to have failed, not to be coming', async () => {
  availability = () => {
    throw new ApiError(503, 'unavailable', 'Try again');
  };
  await mount();
  await vi.waitFor(() =>
    expect(
      container.querySelector('button')?.getAttribute('data-tooltip'),
    ).toBe(sdkCopy.availabilityFailed),
  );
  expect(container.querySelector('a')).toBeNull();
});

// Fails if someone leaves the button disabled once setup is available.
it('opens the setup page once setup is available', async () => {
  availability = () => ({ available: true });
  await mount();
  await vi.waitFor(() =>
    expect(container.querySelector('a')?.getAttribute('href')).toBe(
      routes.journeysSetup,
    ),
  );
});

// Fails if someone shows the failure or checking words when the API said
// setup is off: the button would hint at something the organization lacks.
it('says "Coming soon" while setup is not available', async () => {
  availability = () => ({ available: false });
  await mount();
  await vi.waitFor(() => expect(tooltip()).toBe(sdkCopy.comingSoon));
});

// Fails if someone reads a check still running as "not available".
it('says it is checking while the check runs', async () => {
  availability = () => new Promise(() => undefined);
  await mount();
  await vi.waitFor(() => expect(asked).toBe(1));
  expect(tooltip()).toBe(sdkCopy.checkingAvailability);
});

// Fails if someone asks for availability inside the tour: the tour's
// requests go to sample routes, which have none, so the button would say
// the check failed.
it('asks nothing inside the tour, and says it opens outside it', async () => {
  availability = () => ({ available: true });
  await mount(true);
  expect(tooltip()).toBe(sdkCopy.inTour);
  expect(container.querySelector('a')).toBeNull();
  expect(asked).toBe(0);
});
