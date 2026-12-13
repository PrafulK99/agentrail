// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  QueryClient,
  QueryClientProvider,
  notifyManager,
} from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { z } from 'zod';
import type { Topic } from '@agentrail/contracts';
import { ApiError } from '../../api/errors';
import { topicCopy as copy } from '../../features/topics/copy';
import { TopicDeleteDialog } from '../../features/topics/topic-delete-dialog';

vi.mock('@agentrail/web-auth', () => ({
  useSession: () => ({ user: { id: 'user' } }),
}));
vi.mock('../../lib/organization-context', () => ({
  useOrganization: () => ({
    organization: { id: 'org' },
    workspace: {
      id: 'workspace',
      name: 'Mailer',
      normalizedDomain: 'mailer.test',
    },
    role: 'admin',
  }),
}));
vi.mock('../../lib/auth/use-api', () => ({ useApi: () => api }));
vi.mock('../../lib/auth/actions', () => ({ reauthenticate: vi.fn() }));
vi.mock('@agentrail/ui/components/sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

// Mailer's workspace: "Transactional email" holds scenarios, "Broadcasts"
// is where they could move.
const EMAIL: Topic = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Transactional email',
  description: null,
};
const BROADCASTS: Topic = {
  id: '22222222-2222-4222-8222-222222222222',
  name: 'Broadcasts',
  description: null,
};
const TOPIC_PATH = `/v1/workspaces/workspace/topics/${EMAIL.id}`;

let deletes: unknown[] = [];

// The API as the dialog reaches it: the topic holds scenarios, so a delete
// that says nothing about them is refused, as topics/service.ts refuses it.
function api<T>(
  path: string,
  schema: z.ZodType<T>,
  options: { method?: string; body?: unknown } = {},
): Promise<T> {
  const method = options.method ?? 'GET';
  if (method === 'GET' && path.startsWith('/v1/workspaces/workspace/topics?'))
    return Promise.resolve(
      schema.parse({
        items: [EMAIL, BROADCASTS],
        total: 2,
        page: 1,
        pageSize: 100,
      }),
    );
  if (method === 'DELETE' && path === TOPIC_PATH) {
    deletes.push(options.body);
    const body = options.body as { children?: { action: string } };
    if (!body.children)
      return Promise.reject(
        new ApiError(
          409,
          'TOPIC_CHILDREN_OUTCOME_REQUIRED',
          'This topic groups 3 scenario(s). Choose whether to move them to another topic or delete them with it.',
        ),
      );
    return Promise.resolve(
      schema.parse({
        deletedTopicId: EMAIL.id,
        reassignedScenarios: 0,
        deletedScenarios: 3,
      }),
    );
  }
  return Promise.reject(new Error(`Unexpected ${method} ${path}`));
}

let root: Root | undefined;

async function settle() {
  for (let round = 0; round < 3; round += 1) {
    await act(async () => {
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    });
  }
}

function button(name: string) {
  return [...document.body.querySelectorAll('button')].find(
    (one) => one.textContent.trim() === name,
  );
}

async function click(element: Element | undefined | null) {
  expect(element).toBeTruthy();
  act(() => {
    element?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await settle();
}

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  notifyManager.setScheduler(queueMicrotask);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  deletes = [];
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = '';
});

// Fails if someone sends the delete without `children` once the API says the
// topic has scenarios: every delete of a topic with scenarios would answer
// 409 and nothing could remove it.
it('asks what happens to the scenarios once the API names them, and sends that choice', async () => {
  const onClose = vi.fn();
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  act(() => {
    root?.render(
      <QueryClientProvider client={client}>
        <TopicDeleteDialog topic={EMAIL} onClose={onClose} />
      </QueryClientProvider>,
    );
  });
  await settle();

  await click(button(copy.confirmRemove));
  expect(document.body.textContent).toContain(
    'This topic groups 3 scenario(s).',
  );

  const deleteThem = [...document.body.querySelectorAll('[role="radio"]')].find(
    (radio) => radio.getAttribute('value') === 'delete',
  );
  await click(deleteThem);
  await click(button(copy.confirmRemove));

  expect(deletes).toEqual([{}, { children: { action: 'delete' } }]);
  expect(onClose).toHaveBeenCalled();
});
