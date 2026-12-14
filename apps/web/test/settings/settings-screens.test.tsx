// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { z } from 'zod';
import type {
  InvitationSummary,
  OrganizationMemberSummary,
  OrganizationPeopleResponse,
} from '@agentrail/contracts';
import { toast } from '@agentrail/ui/components/sonner';
import { memberCopy } from '../../features/members/copy';
import { MembersScreen } from '../../features/members/screen';
import { settingsCopy } from '../../features/settings/copy';
import { OverviewScreen } from '../../features/settings/overview-screen';
import { SettingsLayout } from '../../features/settings/settings-layout';
import { button, prepareDom, render, settle } from '../support/render';

const ORG = '00000000-0000-4000-8000-0000000000a1';
const USER = '00000000-0000-4000-8000-0000000000b1';

const state = vi.hoisted(() => ({ role: 'admin' }));

vi.mock('@agentrail/web-auth', () => ({
  useSession: () => ({ user: { id: '00000000-0000-4000-8000-0000000000b1' } }),
}));
vi.mock('../../lib/organization-context', () => ({
  useOrganization: () => ({
    organization: {
      id: '00000000-0000-4000-8000-0000000000a1',
      name: 'Northwind',
    },
    workspace: {
      id: '00000000-0000-4000-8000-0000000000c1',
      name: 'Northwind',
      normalizedDomain: 'example.com',
      websiteUrl: 'https://example.com',
    },
    role: state.role,
  }),
}));
vi.mock('../../lib/auth/use-api', () => ({ useApi: () => api }));
vi.mock('../../lib/auth/actions', () => ({ reauthenticate: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
vi.mock('@agentrail/ui/components/sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const member: OrganizationMemberSummary = {
  id: '00000000-0000-4000-8000-0000000000d1',
  orgId: ORG,
  userId: USER,
  email: 'sam@example.com',
  role: 'admin',
  status: 'active',
  createdAt: '2026-11-01T10:00:00.000Z',
};
const invitation: InvitationSummary = {
  id: '00000000-0000-4000-8000-0000000000e1',
  orgId: ORG,
  email: 'riley@example.com',
  role: 'member',
  status: 'pending',
  expiresAt: '2026-12-20T10:00:00.000Z',
};
const INVITE_URL = 'https://auth.example.com/invite/abc';

let requests: string[];
let peoplePages: Record<string, OrganizationPeopleResponse>;

function people(
  cursor: string,
  overrides: Partial<OrganizationPeopleResponse> = {},
): OrganizationPeopleResponse {
  return {
    items: [
      { kind: 'member', entity: member },
      { kind: 'invitation', entity: invitation },
    ],
    counts: {
      all: 45,
      current: 45,
      active: 44,
      inactive: 0,
      pending: 1,
      history: 0,
    },
    nextCursor: cursor === '' ? 'next-1' : null,
    previousCursor: cursor === '' ? null : 'previous.1',
    ...overrides,
  };
}

// The API the Settings screens reach.
function api<T>(path: string, schema: z.ZodType<T>) {
  requests.push(path);
  const url = new URL(path, 'https://api.example.com');
  if (url.pathname === '/v1/auth/bootstrap')
    return Promise.resolve(
      schema.parse({
        userId: USER,
        email: member.email,
        canCreateOrganization: true,
        inviteCodeRequired: false,
        inviteCodesEnabled: false,
        pendingInvitationCount: 0,
      }),
    );
  if (url.pathname.endsWith('/settings-overview'))
    return Promise.resolve(
      schema.parse({
        members: { active: 44, pending: 1 },
        agents: { connected: 0 },
        sources: { total: 2, receiving: 2, awaitingFirstEvent: 0 },
        plugins: { total: 1 },
        feedback: { projects: 1 },
      }),
    );
  if (url.pathname.endsWith('/link'))
    return Promise.resolve(schema.parse({ url: INVITE_URL }));
  if (url.pathname.endsWith('/people')) {
    const cursor = url.searchParams.get('cursor') ?? '';
    return Promise.resolve(schema.parse(peoplePages[cursor] ?? people(cursor)));
  }
  if (url.pathname.endsWith('/memberships'))
    return Promise.resolve(schema.parse({ items: [member], nextCursor: null }));
  return Promise.reject(new Error(`Unexpected request ${path}`));
}

let page: Awaited<ReturnType<typeof render>> | undefined;
let writeText: ReturnType<typeof vi.fn>;

beforeEach(() => {
  prepareDom();
  requests = [];
  peoplePages = {};
  state.role = 'admin';
  window.history.replaceState(null, '', '/organization/members');
  writeText = vi.fn(() => Promise.resolve());
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
  vi.mocked(toast.success).mockClear();
});

afterEach(() => {
  page?.unmount();
  page = undefined;
  document.body.innerHTML = '';
});

async function show(node: React.ReactNode) {
  page = await render(node);
  await settle();
  return page.container;
}

// Fails if someone lets a Member's Overview ask for the Admin-only setup
// counts, which the API refuses with 403.
it('never asks a Member’s Overview for the setup counts', async () => {
  state.role = 'member';
  const container = await show(<OverviewScreen />);

  expect(container.textContent).toContain(settingsCopy.youAre.member);
  expect(container.textContent).toContain('example.com · 44 members');
  expect(container.textContent).not.toContain(settingsCopy.needsYou(1));
  expect(requests.some((path) => path.endsWith('/settings-overview'))).toBe(
    false,
  );
});

// Fails if someone drops a "needs you" row the counts call for, sends its link
// somewhere other than the tab that fixes it, or drops the All set statuses.
it('lists what needs an Admin, each with a jump to its tab', async () => {
  const container = await show(<OverviewScreen />);

  expect(container.textContent).toContain(settingsCopy.needsYou(2));
  const membersRow = container.querySelector<HTMLAnchorElement>(
    'a[href="/organization/members?status=pending"]',
  );
  const agentsRow = container.querySelector<HTMLAnchorElement>(
    'a[href="/account/agents"]',
  );
  expect(membersRow?.textContent).toContain('Resend invite');
  expect(agentsRow?.textContent).toContain('Connect');
  expect(container.textContent).toContain(settingsCopy.allSet);
  expect(container.textContent).toContain('Set');
  expect(container.textContent).toContain('Signed in');
  expect(container.textContent).toContain('Accepting');
});

// Fails if Settings tabs drop their icons or the Members tab loses its active
// member count.
it('shows icons on every Settings tab and the active count on Members', async () => {
  window.history.replaceState(null, '', '/organization/overview');
  const container = await show(
    <SettingsLayout>
      <div>Overview content</div>
    </SettingsLayout>,
  );

  const nav = container.querySelector(
    `nav[aria-label="${settingsCopy.navigation}"]`,
  );
  const tabs = [...(nav?.querySelectorAll('a') ?? [])];
  expect(tabs.length).toBeGreaterThanOrEqual(8);
  expect(
    tabs.every((tab) => tab.querySelector('svg[aria-hidden="true"]') !== null),
  ).toBe(true);
  const membersTab = tabs.find((tab) =>
    tab.getAttribute('href')?.endsWith('/organization/members'),
  );
  expect(
    membersTab?.querySelector('[data-slot="settings-tab-count"]')?.textContent,
  ).toContain('44');
});

// Fails if SettingsLayout stops exposing clickable scroll buttons when the
// horizontal tab strip overflows, or if scrolling to an edge fails to show the
// opposite control and dismiss the finished one.
it('scrolls an overflowing Settings tab row with its left and right buttons', async () => {
  window.history.replaceState(null, '', '/organization/overview');
  const container = await show(
    <SettingsLayout>
      <div>Overview content</div>
    </SettingsLayout>,
  );

  const nav = container.querySelector<HTMLElement>(
    `nav[aria-label="${settingsCopy.navigation}"]`,
  );
  if (!nav) throw new Error('missing Settings nav');

  let scrollLeft = 0;
  Object.defineProperties(nav, {
    clientWidth: { configurable: true, get: () => 400 },
    scrollWidth: { configurable: true, get: () => 600 },
    scrollLeft: {
      configurable: true,
      get: () => scrollLeft,
      set: (value: number) => {
        scrollLeft = Math.max(0, Math.min(200, value));
      },
    },
  });
  Object.defineProperty(nav, 'scrollBy', {
    configurable: true,
    value: (options: ScrollToOptions) => {
      nav.scrollLeft += options.left ?? 0;
      nav.dispatchEvent(new Event('scroll'));
    },
  });

  await act(async () => {
    nav.dispatchEvent(new Event('scroll'));
    await Promise.resolve();
  });

  const rightButton = container.querySelector<HTMLButtonElement>(
    `button[aria-label="${settingsCopy.scrollRight}"]`,
  );
  expect(rightButton).not.toBeNull();
  expect(
    container.querySelector(`button[aria-label="${settingsCopy.scrollLeft}"]`),
  ).toBeNull();

  await act(async () => {
    rightButton?.click();
    await Promise.resolve();
  });

  expect(scrollLeft).toBe(200);
  expect(
    container.querySelector(`button[aria-label="${settingsCopy.scrollRight}"]`),
  ).toBeNull();
  const leftButton = container.querySelector<HTMLButtonElement>(
    `button[aria-label="${settingsCopy.scrollLeft}"]`,
  );
  expect(leftButton).not.toBeNull();

  await act(async () => {
    leftButton?.click();
    await Promise.resolve();
  });

  expect(scrollLeft).toBe(0);
  expect(
    container.querySelector(`button[aria-label="${settingsCopy.scrollLeft}"]`),
  ).toBeNull();
  expect(
    container.querySelector(`button[aria-label="${settingsCopy.scrollRight}"]`),
  ).not.toBeNull();
});

// Fails if someone builds the invite link on the client, caches it, or
// copies anything but the address the API returned on that click.
it('reads an invite’s link on Copy invite link and copies what the API sent', async () => {
  const container = await show(<MembersScreen />);
  await act(async () => {
    const trigger = button(
      container,
      `Invitation actions: ${invitation.email}`,
    );
    trigger.focus();
    trigger.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
    await Promise.resolve();
  });
  await settle();
  const copyItem = [...document.querySelectorAll('[role="menuitem"]')].find(
    (item) => item.textContent.trim() === memberCopy.copyLink,
  );
  if (!(copyItem instanceof HTMLElement)) throw new Error('no Copy item');
  expect(requests.some((path) => path.endsWith('/link'))).toBe(false);

  await act(async () => {
    copyItem.click();
    await Promise.resolve();
  });
  await settle();

  expect(requests).toContain(
    `/v1/organizations/${ORG}/invitations/${invitation.id}/link`,
  );
  expect(writeText).toHaveBeenCalledWith(INVITE_URL);
  expect(toast.success).toHaveBeenCalledWith(memberCopy.linkCopied);
});

// Fails if someone pages Members on the client again, or sends the wrong
// cursor for Next and Previous.
it('pages people with the API’s next and previous cursors', async () => {
  const container = await show(<MembersScreen />);
  const read = () =>
    requests.filter((path) => path.includes('/people')).at(-1) ?? '';
  expect(read()).not.toContain('cursor=');

  await act(async () => {
    button(container, memberCopy.nextPage).click();
    await Promise.resolve();
  });
  await settle();
  expect(read()).toContain('cursor=next-1');
  expect(container.textContent).toContain('2 / 3');

  await act(async () => {
    button(container, memberCopy.previousPage).click();
    await Promise.resolve();
  });
  await settle();
  expect(read()).toContain('cursor=previous.1');
  expect(container.textContent).toContain('1 / 3');
});
