import { afterEach, expect, it, vi } from 'vitest';
import { createLocalAuthApi } from './local-api';

afterEach(() => vi.unstubAllGlobals());

it('routes credential operations to the local API and forwards rotation credentials', async () => {
  const body = {
    accessToken: 'example-access',
    csrfToken: 'example-next-csrf',
    organizationId: 'acme',
    accessTokenExpiresAt: '2030-01-01T00:05:00.000Z',
    sessionExpiresAt: '2030-01-01T12:00:00.000Z',
  };
  const fetch = vi.fn((url: URL) =>
    Promise.resolve(
      url.pathname.endsWith('/login') || url.pathname.endsWith('/refresh')
        ? Response.json(body, {
            headers: {
              'set-cookie':
                '__Host-agentrail_session=example-next; Path=/; Secure; HttpOnly',
            },
          })
        : Response.json({ status: 'accepted' }, { status: 202 }),
    ),
  );
  vi.stubGlobal('fetch', fetch);
  const api = createLocalAuthApi('https://api.example.com');
  const account = { email: 'pat@example.com', password: 'example-password' };
  const login = await api.login(account);
  const refreshed = await api.refresh(login, 'acme');
  expect(refreshed).toMatchObject(body);
  expect(refreshed.refreshToken).toBe('example-next');
  await api.logout(refreshed);
  await api.signup(account);
  await api.verifyEmail('example-token');
  await api.resendVerification(account.email);
  await api.requestPasswordReset(account.email);
  await api.confirmPasswordReset('example-token', account.password);
  expect(fetch.mock.calls.map(([url]) => url.pathname)).toEqual(
    [
      'login',
      'refresh',
      'logout',
      'signup',
      'verify-email',
      'verify-email/resend',
      'password-reset',
      'password-reset/confirm',
    ].map((path) => `/v1/auth/local/${path}`),
  );
  expect(fetch).toHaveBeenNthCalledWith(
    2,
    new URL('https://api.example.com/v1/auth/local/refresh'),
    expect.objectContaining({
      body: JSON.stringify({ organizationId: 'acme' }),
      headers: expect.objectContaining({
        cookie: '__Host-agentrail_session=example-next',
        'x-csrf-token': body.csrfToken,
      }) as unknown,
    }),
  );
});
