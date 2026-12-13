import { unsealData } from 'iron-session';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '../../app/reset-password/open/route';

// The real module refuses to load outside a React Server Component build.
vi.mock('server-only', () => ({}));

const cookiePassword = 'a-test-cookie-password-of-32-chars!';

beforeEach(() => {
  vi.stubEnv('SESSION_SECRET', cookiePassword);
  vi.stubEnv('WEB_ORIGIN', 'https://app.example.com');
  vi.stubEnv('API_INTERNAL_URL', 'https://api.example.com');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('opening a reset link', () => {
  // Fails if someone redirects with the token still in the URL, drops the
  // no-referrer policy, or stores the token where browser code can read it.
  it('moves the token into a sealed cookie and lands on the clean reset page', async () => {
    const response = await GET(
      new NextRequest(
        'https://app.example.com/reset-password/open?token=reset-secret',
      ),
    );
    expect(response.headers.get('location')).toBe(
      'https://app.example.com/reset-password',
    );
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    const cookie = response.cookies.get('argus-password-reset');
    expect(cookie).toMatchObject({ httpOnly: true, path: '/reset-password' });
    expect(cookie?.value).not.toContain('reset-secret');
    expect(
      await unsealData(cookie?.value ?? '', { password: cookiePassword }),
    ).toEqual({ purpose: 'password-reset', token: 'reset-secret' });
  });
});
