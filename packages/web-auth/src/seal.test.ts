import { afterEach, expect, it, vi } from 'vitest';
import { sealSession, unsealSession } from './seal';

afterEach(() => vi.unstubAllEnvs());

it('reads a sealed session only with the matching SESSION_SECRET', async () => {
  vi.stubEnv('SESSION_SECRET', 'a'.repeat(32));
  const session = {
    accessToken: 'access-example',
    csrfToken: 'csrf-example',
    refreshToken: 'refresh-example',
    cookieName: '__Host-agentrail_session' as const,
    accessTokenExpiresAt: '2030-01-01T00:05:00.000Z',
    sessionExpiresAt: '2030-01-01T12:00:00.000Z',
    organizationId: null,
    email: 'pat@example.com',
  };
  const sealed = await sealSession(session);
  expect(sealed).not.toContain(session.refreshToken);
  expect(await unsealSession(sealed)).toEqual(session);
  vi.stubEnv('SESSION_SECRET', 'b'.repeat(32));
  expect(await unsealSession(sealed)).toBeNull();
});
