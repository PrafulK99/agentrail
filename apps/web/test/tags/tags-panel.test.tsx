// @vitest-environment jsdom
import type { z } from 'zod';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { TagsPanel } from '../../features/tags/tags-panel';
import { prepareDom, render, settle } from '../support/render';

let resolveAllTags: ((value: unknown) => void) | undefined;

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/tags',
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
vi.mock('../../lib/auth/use-api', () => ({ useApi: () => api }));
vi.mock('../../lib/auth/actions', () => ({ reauthenticate: vi.fn() }));

const tagItems = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    slug: 'intent_onboarding',
    name: 'Intent: Onboarding',
    asks: 3,
    runs: 12,
    lastRunAt: '2026-12-15T10:00:00.000Z',
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    slug: 'stage_checkout',
    name: 'Stage: Checkout',
    asks: 1,
    runs: 4,
    lastRunAt: null,
  },
];

async function api<T>(path: string, schema: z.ZodType<T>): Promise<T> {
  if (path.includes('pageSize=100')) {
    const payload = await new Promise((resolve) => {
      resolveAllTags = resolve;
    });
    return schema.parse(payload);
  }
  if (path.startsWith('/v1/workspaces/workspace/tags')) {
    return schema.parse({
      items: tagItems,
      total: 2,
      page: 1,
      pageSize: 20,
    });
  }
  throw new Error(`Unexpected request ${path}`);
}

beforeAll(prepareDom);

beforeEach(() => {
  resolveAllTags = undefined;
});

afterEach(() => {
  document.body.innerHTML = '';
});

// Fails if someone re-blocks TagsPanel's initial table rendering on
// useAllTags() resolving.
it('renders the tag table as soon as useTagPage resolves even while useAllTags is pending', async () => {
  const view = await render(<TagsPanel />);
  await settle();

  expect(view.container.textContent).toContain('Onboarding');
  expect(view.container.textContent).toContain('Checkout');

  resolveAllTags?.({
    items: tagItems,
    total: 2,
    page: 1,
    pageSize: 100,
  });
  await settle();

  expect(view.container.textContent).toContain('Onboarding');
  view.unmount();
});
