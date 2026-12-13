import { NextResponse, type NextRequest } from 'next/server';
import { webAuth } from '@edition/auth-adapter';
import { authIsConfigured } from '@edition/auth-config.server';
import { proxyPublicApiRequest } from './lib/api-proxy';

const publicApiPaths = [
  '/mcp',
  '/.well-known/oauth-protected-resource',
  '/oauth',
  '/device',
];

export default function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname;
  if (
    path === '/.well-known/oauth-authorization-server' ||
    publicApiPaths.some((base) => path === base || path.startsWith(`${base}/`))
  ) {
    return proxyPublicApiRequest(request);
  }
  return authIsConfigured()
    ? webAuth().authProxy(request)
    : NextResponse.next();
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|favicon.svg|brand/|logo/|relay(?:/|$)|api(?:/|$)).*)',
  ],
};
