import { NextRequest } from 'next/server';
import { afterEach, expect, it, vi } from 'vitest';
import { createNextLocalAuth } from './next';
import { RotationCoordinator } from './rotation';
import { sealSession, unsealSession } from './seal';

const jar = vi.hoisted(() => new Map<string, string>());
vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) => ({ value: jar.get(name) }),
      set: (name: string, value: string) => jar.set(name, value),
    }),
}));

afterEach(() => {
  jar.clear();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([
  ['http://localhost:3000', false],
  ['https://app.example.com', true],
])(
  'writes the switched cookie to both proxy responses at %s after a single refresh',
  async (origin, secure) => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('WEB_ORIGIN', origin);
    vi.stubEnv('SESSION_SECRET', 'a'.repeat(32));
    const rotate = vi.spyOn(RotationCoordinator.prototype, 'rotate');
    const adapter = createNextLocalAuth('https://api.example.com');
    const claims = Buffer.from(
      JSON.stringify({ sub: 'user-acme', sid: 'session-acme' }),
    ).toString('base64url');
    const accessToken = `eyJhbGciOiJFZERTQSJ9.${claims}.signature`;
    const sessionExpiresAt = new Date(Date.now() + 60_000).toISOString();
    const original = await sealSession({
      email: 'pat@example.com',
      cookieName: '__Host-agentrail_session',
      accessToken,
      csrfToken: 'csrf-0',
      refreshToken: 'refresh-0',
      organizationId: null,
      accessTokenExpiresAt: new Date(0).toISOString(),
      sessionExpiresAt,
    });
    const started = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const calls: Array<[string | null, string | null, string | undefined]> = [];
    vi.stubGlobal('fetch', async (_url: URL, init: RequestInit) => {
      const headers = new Headers(init.headers);
      const body = typeof init.body === 'string' ? init.body : undefined;
      calls.push([headers.get('cookie'), headers.get('x-csrf-token'), body]);
      const generation = calls.length;
      if (generation === 1) {
        started.resolve();
        await resume.promise;
      }
      return Response.json(
        {
          accessToken,
          csrfToken: `csrf-${generation}`,
          organizationId: body ? 'acme' : null,
          accessTokenExpiresAt: new Date(Date.now() + 30_000).toISOString(),
          sessionExpiresAt,
        },
        {
          headers: {
            'set-cookie': `__Host-agentrail_session=refresh-${generation}; Path=/; Secure; HttpOnly`,
          },
        },
      );
    });
    const request = () =>
      new NextRequest(origin, {
        headers: { cookie: `agentrail_web_session=${original}` },
      });
    jar.set('agentrail_web_session', original);
    const first = adapter.authProxy(request());
    await started.promise;
    const parallel = adapter.authProxy(request());
    const switched = adapter.refreshSession('acme');
    await vi.waitFor(() => expect(rotate).toHaveBeenCalledTimes(3));
    resume.resolve();

    const [response, duplicate, session] = await Promise.all([
      first,
      parallel,
      switched,
    ]);
    const sealed = jar.get('agentrail_web_session') ?? '';
    expect(await unsealSession(sealed)).toMatchObject({
      refreshToken: 'refresh-2',
      csrfToken: 'csrf-2',
    });
    expect(session).toMatchObject({ organizationId: 'acme' });
    expect(response.headers.get('set-cookie')).toBe(
      duplicate.headers.get('set-cookie'),
    );
    expect(response.cookies.get('agentrail_web_session')?.value).toBe(sealed);
    expect(response.cookies.get('agentrail_web_session')?.secure ?? false).toBe(
      secure,
    );
    expect(calls).toEqual([
      ['__Host-agentrail_session=refresh-0', 'csrf-0', undefined],
      [
        '__Host-agentrail_session=refresh-1',
        'csrf-1',
        JSON.stringify({ organizationId: 'acme' }),
      ],
    ]);
  },
);
