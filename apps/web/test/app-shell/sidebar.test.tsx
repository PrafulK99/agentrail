// @vitest-environment jsdom
import { act, useState } from 'react';
import type { z } from 'zod';
import { SidebarProvider, useSidebar } from '@agentrail/ui/components/sidebar';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { useSidebarCounts } from '../../components/layout/sidebar-counts';
import {
  sidebarNavigation,
  SidebarNavigationLink,
  visibleDestinationGroups,
} from '../../components/layout/sidebar-navigation';
import { routes } from '../../lib/routes';
import { prepareDom, render, settle } from '../support/render';

let tourActive = false;
let recommendationsAnswer: () => Promise<unknown>;
const requested: string[] = [];

vi.mock('@edition/destinations', async (importOriginal) => {
  const core = await importOriginal<typeof import('@edition/destinations')>();
  return {
    ...core,
    destinations: [
      ...core.destinations,
      core.destination(
        {
          href: '/edition-page',
          label: 'Edition page',
          icon: core.sidebarNavigation.alerts.icon,
        },
        'sidebar-traffic',
        undefined,
        'edition-feature',
      ),
    ],
  };
});

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => routes.analytics,
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@agentrail/web-auth', () => ({
  useSession: () => ({ user: { id: 'user' } }),
}));
vi.mock('../../lib/organization-context', () => ({
  useOrganization: () => ({
    organization: { id: 'org' },
    workspace: { id: 'workspace', name: 'Northwind' },
    role: 'admin',
  }),
}));
vi.mock('../../features/tour/tour-context', () => ({
  useTour: () => ({ active: tourActive }),
}));
vi.mock('../../lib/auth/use-api', () => ({ useApi: () => api }));

async function api<T>(path: string, schema: z.ZodType<T>): Promise<T> {
  requested.push(path);
  if (path === '/v1/workspaces/workspace/recommendations/badge')
    return schema.parse(await recommendationsAnswer());
  if (path === '/v1/workspaces/workspace/journey-alerts/badge')
    return schema.parse({ newStops: 2 });
  throw new Error(`Unexpected request ${path}`);
}

beforeAll(prepareDom);

beforeEach(() => {
  tourActive = false;
  requested.length = 0;
  recommendationsAnswer = () => Promise.resolve({ open: 4 });
  document.cookie = 'sidebar_state=true; path=/';
});

afterEach(() => {
  document.body.innerHTML = '';
});

const hrefs = (groups: readonly (readonly { href: string }[])[]) =>
  groups.map((group) => group.map((item) => item.href));

// Fails if the sidebar's rows or groups move, or a hidden or removed page
// (such as Command centre) comes back as a row. Core lists no edition row
// whatever capabilities arrive from the active edition.
it('lists the designed rows in four groups', () => {
  const coreGroups = visibleDestinationGroups(new Set());
  expect(hrefs(coreGroups)).toEqual([
    [routes.productHome],
    [
      routes.analytics,
      routes.recommendations,
      routes.workflows,
      routes.executions,
    ],
    [routes.agentReadiness],
    [routes.journeys, routes.sessionReplay, routes.alerts],
  ]);
  expect(hrefs(visibleDestinationGroups(new Set(['another-feature'])))).toEqual(
    hrefs(coreGroups),
  );
  const listed = hrefs(coreGroups).flat();
  for (const hidden of [
    routes.prChecks,
    routes.plugins,
    routes.sources,
    routes.feedback,
    '/command-centre',
  ])
    expect(listed).not.toContain(hidden);
});

// Fails if an edition's row is filtered out when its capability is present.
it("shows an edition's row when the organization has its capability", () => {
  const groups = visibleDestinationGroups(new Set(['edition-feature']));

  expect(hrefs(groups)[3]).toEqual([
    routes.journeys,
    routes.sessionReplay,
    routes.alerts,
    '/edition-page',
  ]);
});

function CountedRows({ activeHref }: { activeHref: string }) {
  const counts = useSidebarCounts();
  return (
    <>
      {[sidebarNavigation.recommendations, sidebarNavigation.alerts].map(
        (item) => {
          const count = counts.get(item.href);
          return (
            <SidebarNavigationLink
              key={item.href}
              item={count === undefined ? item : { ...item, count }}
              activeHref={activeHref}
            />
          );
        },
      )}
    </>
  );
}

function row(href: string) {
  const link = document.querySelector(`a[href="${href}"]`);
  if (!link) throw new Error(`no row ${href}`);
  return {
    badge: link.querySelector('[data-slot="count-badge"]'),
    dot: link.querySelector('[data-slot="navigation-dot"]'),
  };
}

// Fails if Recommendations loses its open count or Alerts its new stops, a
// count drops the active look on the current row, or the rail loses its dot.
it('counts open recommendations and new alert stops on their rows', async () => {
  const view = await render(
    <SidebarProvider>
      <CountedRows activeHref={routes.recommendations} />
    </SidebarProvider>,
  );
  await settle();
  const recommendations = row(routes.recommendations);
  expect(recommendations.badge?.textContent).toBe('4');
  expect(recommendations.badge?.getAttribute('data-variant')).toBe('active');
  expect(recommendations.dot).not.toBeNull();
  const alerts = row(routes.alerts);
  expect(alerts.badge?.textContent).toBe('2');
  expect(alerts.badge?.getAttribute('data-variant')).toBe('default');
  view.unmount();
});

// Fails if a failed or zero count still draws a badge, or Alerts is read
// while a tour runs.
it('shows no count at zero, after a failed read, or for Alerts in a tour', async () => {
  recommendationsAnswer = () => Promise.resolve({ open: 0 });
  const zero = await render(
    <SidebarProvider>
      <CountedRows activeHref={routes.analytics} />
    </SidebarProvider>,
  );
  await settle();
  expect(row(routes.recommendations).badge).toBeNull();
  expect(row(routes.recommendations).dot).toBeNull();
  zero.unmount();

  recommendationsAnswer = () => Promise.reject(new Error('unavailable'));
  tourActive = true;
  requested.length = 0;
  const failed = await render(
    <SidebarProvider>
      <CountedRows activeHref={routes.analytics} />
    </SidebarProvider>,
  );
  await settle();
  expect(row(routes.recommendations).badge).toBeNull();
  expect(row(routes.alerts).badge).toBeNull();
  expect(requested).not.toContain(
    '/v1/workspaces/workspace/journey-alerts/badge',
  );
  failed.unmount();
});

// The shell holds the sidebar on its rail while Coon is open.
function RailHarness() {
  const [coonOpen, setCoonOpen] = useState(false);
  return (
    <SidebarProvider railHeld={coonOpen}>
      <RailProbe />
      <button type="button" onClick={() => setCoonOpen((open) => !open)}>
        coon
      </button>
    </SidebarProvider>
  );
}

function RailProbe() {
  const { state, toggleSidebar } = useSidebar();
  return (
    <button type="button" data-state={state} onClick={toggleSidebar}>
      toggle
    </button>
  );
}

async function press(name: string) {
  const control = [...document.querySelectorAll('button')].find(
    (button) => button.textContent === name,
  );
  if (!control) throw new Error(`no ${name}`);
  await act(async () => {
    control.click();
    await Promise.resolve();
  });
}

const sidebarState = () =>
  document.querySelector('button[data-state]')?.getAttribute('data-state');

// Fails if opening Coon stops collapsing the sidebar to its rail, closing it
// does not put back how the person left it, or the hold overwrites their
// saved choice.
it('collapses to the rail while Coon is open and restores the earlier state', async () => {
  const view = await render(<RailHarness />);
  await settle();
  expect(sidebarState()).toBe('expanded');
  await press('coon');
  expect(sidebarState()).toBe('collapsed');
  expect(document.cookie).toContain('sidebar_state=true');
  await press('coon');
  expect(sidebarState()).toBe('expanded');

  // Collapsed by the person before Coon opens: it stays collapsed after.
  await press('toggle');
  expect(sidebarState()).toBe('collapsed');
  await press('coon');
  expect(sidebarState()).toBe('collapsed');
  await press('coon');
  expect(sidebarState()).toBe('collapsed');

  // Expanding while Coon is open is the person's choice, and it stays.
  await press('coon');
  await press('toggle');
  expect(sidebarState()).toBe('expanded');
  await press('coon');
  expect(sidebarState()).toBe('expanded');
  view.unmount();
});
