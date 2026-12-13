import { afterEach, expect, it, vi } from 'vitest';
import { readInvitation, sealInvitation } from './invitation-intent';

import { readResetToken, sealResetToken } from './reset-intent';

const jar = vi.hoisted(() => new Map<string, string>());
vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) => ({ value: jar.get(name) }),
    }),
}));

afterEach(() => {
  jar.clear();
  vi.unstubAllEnvs();
});

it('recovers an invitation from its sealed cookie and rejects a cookie sealed with a different key', async () => {
  vi.stubEnv('SESSION_SECRET', 'a'.repeat(32));
  const sealed = await sealInvitation('example-invitation');
  expect(sealed).not.toContain('example-invitation');
  jar.set('argus-invitation', sealed);
  expect(await readInvitation()).toBe('example-invitation');
  vi.stubEnv('SESSION_SECRET', 'b'.repeat(32));
  expect(await readInvitation()).toBeNull();
});

it('accepts reset tokens and rejects invitation seals in the reset cookie', async () => {
  vi.stubEnv('SESSION_SECRET', 'a'.repeat(32));
  jar.set('argus-password-reset', await sealResetToken('example-reset'));
  expect(await readResetToken()).toBe('example-reset');
  jar.set('argus-password-reset', await sealInvitation('example-invitation'));
  expect(await readResetToken()).toBeNull();
});
