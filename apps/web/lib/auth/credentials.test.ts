import { createLocalAuthApi } from '@agentrail/web-auth/local-api';
import { afterEach, expect, it, vi } from 'vitest';
import { startSignUp } from './credentials';

vi.mock('./adapter', () => ({
  localAuth: () => createLocalAuthApi('https://api.example.com'),
}));
vi.mock('./config.server', () => ({ authIsConfigured: () => true }));
vi.mock('./sign-in.server', () => ({}));
vi.mock('../../features/auth/reset-intent.server', () => ({}));
afterEach(() => vi.unstubAllGlobals());

it('only reports closed signup for the invitation-required refusal', async () => {
  const account = { email: 'pat@example.com', password: 'example-password' };
  const refusal = (code: string) =>
    Response.json(
      { code, message: 'Refused', requestId: 'request' },
      { status: 403 },
    );
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(refusal('SIGNUP_INVITATION_REQUIRED'))
      .mockResolvedValueOnce(refusal('FORBIDDEN')),
  );
  await expect(startSignUp(account)).resolves.toEqual({
    status: 'rejected',
    reason: 'invitation-required',
  });
  await expect(startSignUp(account)).rejects.toMatchObject({
    status: 403,
    code: 'FORBIDDEN',
  });
});
