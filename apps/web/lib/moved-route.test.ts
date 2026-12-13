import { beforeEach, expect, it, vi } from 'vitest';
import { redirectMoved } from './moved-route';

const redirect = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ redirect }));

beforeEach(() => redirect.mockClear());

// Fails if a saved link to a filtered old page lands on the new tab without
// its filters, or a default overrides what the old link asked for.
it('keeps an old link’s query, filling a default only where it had none', async () => {
  await redirectMoved(
    '/organization/feedback',
    Promise.resolve({ q: 'north', status: 'paused', page: ['2'] }),
  );
  expect(redirect).toHaveBeenLastCalledWith(
    '/organization/feedback?q=north&status=paused&page=2',
  );

  await redirectMoved('/organization/members', Promise.resolve({}), {
    status: 'pending',
  });
  expect(redirect).toHaveBeenLastCalledWith(
    '/organization/members?status=pending',
  );

  await redirectMoved(
    '/organization/members',
    Promise.resolve({ status: 'history' }),
    { status: 'pending' },
  );
  expect(redirect).toHaveBeenLastCalledWith(
    '/organization/members?status=history',
  );
});
