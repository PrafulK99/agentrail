import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as resume } from '../../app/connect/resume/route';
import { signInDestination } from '../../lib/auth/sign-in.server';
import { routes } from '../../lib/routes';
import { connectCookieName, sealConnectReturn } from './return.server';

const jar = vi.hoisted(() => new Map<string, string>());

// The real modules need Next's server runtime, which a test cannot load.
vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () =>
    Promise.resolve({
      get: (name: string) => {
        const value = jar.get(name);
        return value === undefined ? undefined : { name, value };
      },
    }),
}));
vi.mock('../invitations/intent.server', () => ({
  readInvitation: () => Promise.resolve(null),
}));

const pending = 'kO2t_Hn5yWq-3Lx8uPzR1';

beforeEach(() => {
  jar.clear();
  vi.stubEnv('API_INTERNAL_URL', 'https://api.example.com');
  vi.stubEnv('SESSION_SECRET', 'a-cookie-password-of-32-characters!');
  vi.stubEnv('WEB_ORIGIN', 'https://app.example.com');
});

function resumeWith(cookie: string | undefined) {
  const request = new NextRequest(
    `https://app.example.com${routes.resumeConnect}`,
  );
  if (cookie !== undefined) request.cookies.set(connectCookieName, cookie);
  return resume(request);
}

describe('signing in from an app’s approval', () => {
  // Fails if someone drops the approval from where a sign-in goes, or stops
  // /connect/resume following the sealed cookie: the person lands in the
  // product and the app waits until its sign-in ends.
  it('lands back on the approval it set out from, once', async () => {
    const sealed = await sealConnectReturn(pending);
    jar.set(connectCookieName, sealed);

    expect(await signInDestination(routes.home)).toBe(routes.resumeConnect);
    const response = await resumeWith(sealed);
    expect(response.headers.get('location')).toBe(
      `https://app.example.com${routes.connect(pending)}`,
    );
    expect(response.cookies.get(connectCookieName)?.value).toBe('');
  });

  // Fails if someone keeps the id in a plain cookie: another site on the
  // domain could then set one and send a person to an approval of its choosing
  // after they sign in.
  it('goes home for a cookie this app did not seal', async () => {
    jar.set(connectCookieName, 'kO2t_planted');

    expect(await signInDestination(routes.home)).toBe(routes.home);
    const response = await resumeWith('kO2t_planted');
    expect(response.headers.get('location')).toBe(
      `https://app.example.com${routes.home}`,
    );
  });
});
