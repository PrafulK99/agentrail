// @vitest-environment jsdom
import { act } from 'react';
import type { z } from 'zod';
import { Bot, CircleAlert, Users } from 'lucide-react';
import type { SettingsOverviewResponse } from '@agentrail/contracts';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import {
  BANNER_ROTATION_MS,
  SystemBanners,
  shellBanners,
  useShellBanners,
  type ShellBanner,
} from '../../components/layout/system-banners';
import { contextCopy } from '../../features/context/copy';
import { prepareDom, render, settle } from '../support/render';

const copy = contextCopy.banners;

let currentRole: 'admin' | 'member' = 'admin';
const requested: string[] = [];

vi.mock('@agentrail/web-auth', () => ({
  useSession: () => ({ user: { id: 'user' } }),
}));
vi.mock('../../lib/organization-context', () => ({
  useOrganization: () => ({
    organization: { id: 'org' },
    workspace: { id: 'workspace', name: 'Northwind' },
    role: currentRole,
  }),
}));
vi.mock('../../lib/auth/use-api', () => ({ useApi: () => api }));

// Every admin setup condition is true.
const setupNeeded: SettingsOverviewResponse = {
  members: { active: 1, pending: 0 },
  agents: { connected: 0 },
  sources: { total: 3, receiving: 1, awaitingFirstEvent: 2 },
  plugins: { total: 0 },
  feedback: { projects: 0 },
};

function api<T>(path: string, schema: z.ZodType<T>): Promise<T> {
  requested.push(path);
  if (path === '/v1/workspaces/workspace/settings-overview')
    return Promise.resolve(schema.parse(setupNeeded));
  return Promise.reject(new Error(`Unexpected request ${path}`));
}

function Strip() {
  return <SystemBanners banners={useShellBanners()} />;
}

const shown = () =>
  document
    .querySelector('[data-slot="system-banner"]')
    ?.getAttribute('data-banner');

beforeAll(prepareDom);

beforeEach(() => {
  currentRole = 'admin';
  requested.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
});

// Fails if someone removes or reorders the silent sources warning.
it('orders the messages by urgency and links to silent sources', () => {
  const banners = shellBanners(setupNeeded, true);
  expect(banners.map((banner) => banner.id)).toEqual([
    'sources-silent',
    'no-agent',
    'one-member',
  ]);
  expect(banners[0]).toMatchObject({
    id: 'sources-silent',
    title: '2 sources awaiting first event',
    detail: 'Journeys are incomplete',
    action: {
      label: 'Review sources',
      href: '/organization/sources',
      external: false,
    },
  });
});

// Fails if someone removes the severity mapping for a shell banner.
it('renders each workspace banner with its severity tone', async () => {
  const banners = shellBanners(setupNeeded, true);
  const tones = [];
  for (const banner of banners) {
    const view = await render(<SystemBanners banners={[banner]} />);
    tones.push(
      view.container
        .querySelector('[data-slot="system-banner"]')
        ?.getAttribute('data-tone'),
    );
    view.unmount();
  }
  expect(tones).toEqual(['warning', 'accent', 'accent']);
});

// Fails if a message loses its icon or shows another message's icon.
it('leads each message with its own icon', async () => {
  const icons = [];
  for (const banner of shellBanners(setupNeeded, true)) {
    const view = await render(<SystemBanners banners={[banner]} />);
    icons.push(
      view.container
        .querySelector('[data-slot="system-banner-icon"]')
        ?.getAttribute('class'),
    );
    view.unmount();
  }
  expect(icons).toEqual([
    expect.stringContaining('lucide-database'),
    expect.stringContaining('lucide-bot'),
    expect.stringContaining('lucide-users'),
  ]);
});

// Fails if a Member's shell asks for the org-wide setup counts, or shows an
// Admin's setup message.
it('never reads the setup counts or shows setup messages for Members', async () => {
  currentRole = 'member';
  const view = await render(<Strip />);
  await settle();
  expect(requested).toEqual([]);
  expect(shown()).toBeUndefined();
  view.unmount();

  currentRole = 'admin';
  const admin = await render(<Strip />);
  await settle();
  expect(requested).toContain('/v1/workspaces/workspace/settings-overview');
  expect(shown()).toBe('sources-silent');
  admin.unmount();
});

const three: ShellBanner[] = [
  { id: 'edition-notice', icon: CircleAlert, tone: 'danger', title: 'Notice' },
  {
    id: 'one-member',
    icon: Users,
    tone: 'accent',
    title: copy.oneMember,
    action: { label: copy.inviteTeam, href: '/members', external: false },
  },
  { id: 'no-agent', icon: Bot, tone: 'accent', title: copy.noAgent },
];

async function advance(ms: number) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
    await Promise.resolve();
  });
}

// Fails if the strip stops rotating every thirty seconds, or keeps rotating
// while the person points at it or has focus inside it.
it('rotates every thirty seconds and holds while hovered or focused', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const view = await render(<SystemBanners banners={three} />);
  expect(shown()).toBe('edition-notice');
  await advance(BANNER_ROTATION_MS - 1);
  expect(shown()).toBe('edition-notice');
  await advance(1);
  expect(shown()).toBe('one-member');

  const strip = view.container.querySelector('section');
  if (!strip) throw new Error('no banner strip');
  await act(async () => {
    strip.dispatchEvent(
      new MouseEvent('pointerover', {
        bubbles: true,
        relatedTarget: document.body,
      }),
    );
    await Promise.resolve();
  });
  await advance(BANNER_ROTATION_MS * 2);
  expect(shown()).toBe('one-member');
  await act(async () => {
    strip.dispatchEvent(
      new MouseEvent('pointerout', {
        bubbles: true,
        relatedTarget: document.body,
      }),
    );
    await Promise.resolve();
  });

  const action = view.container.querySelector('a');
  await act(async () => {
    action?.focus();
    await Promise.resolve();
  });
  await advance(BANNER_ROTATION_MS * 2);
  expect(shown()).toBe('one-member');
  await act(async () => {
    action?.blur();
    await Promise.resolve();
  });
  await advance(BANNER_ROTATION_MS);
  expect(shown()).toBe('no-agent');
  await advance(BANNER_ROTATION_MS);
  expect(shown()).toBe('edition-notice');
  view.unmount();
});

async function press(step: 'previous' | 'next') {
  const arrow = document.querySelector<HTMLButtonElement>(
    `[data-step="${step}"]`,
  );
  if (!arrow) throw new Error(`no ${step} arrow`);
  await act(async () => {
    arrow.click();
    await Promise.resolve();
  });
}

// Fails if the arrows stop stepping (or wrap the wrong way), lose their
// labels, or a step leaves the rotation timer running from before it.
it('steps with labelled arrows and restarts the timer on each step', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const view = await render(<SystemBanners banners={three} />);
  const label = (step: string) =>
    document.querySelector(`[data-step="${step}"]`)?.getAttribute('aria-label');
  expect(label('previous')).toBe(copy.previous);
  expect(label('next')).toBe(copy.next);

  await press('previous');
  expect(shown()).toBe('no-agent');
  await press('next');
  expect(shown()).toBe('edition-notice');
  await press('next');
  expect(shown()).toBe('one-member');

  // The click left the arrow focused, which holds the strip; let go of it.
  await act(async () => {
    (document.activeElement as HTMLElement | null)?.blur();
    await Promise.resolve();
  });
  await advance(BANNER_ROTATION_MS - 5_000);
  await press('previous');
  expect(shown()).toBe('edition-notice');
  await act(async () => {
    (document.activeElement as HTMLElement | null)?.blur();
    await Promise.resolve();
  });
  await advance(BANNER_ROTATION_MS - 1);
  expect(shown()).toBe('edition-notice');
  await advance(1);
  expect(shown()).toBe('one-member');
  view.unmount();
});

// Fails if a message gains a close button or a lone message gains arrows,
// or the strip renders with nothing to say.
it('has no close button or arrows for one message and shows nothing without one', async () => {
  const view = await render(<SystemBanners banners={three.slice(0, 1)} />);
  expect(shown()).toBe('edition-notice');
  expect(view.container.querySelector('button')).toBeNull();
  view.unmount();

  const empty = await render(<SystemBanners banners={[]} />);
  expect(empty.container.innerHTML).toBe('');
  empty.unmount();
});
