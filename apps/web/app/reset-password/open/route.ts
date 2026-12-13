import { NextResponse, type NextRequest } from 'next/server';
import { secureWebCookie } from '@agentrail/web-auth/cookie-policy';
import {
  resetCookieName,
  resetCookiePath,
  resetLifetimeSeconds,
  resetTokenParameter,
  resetTokenSchema,
  sealResetToken,
} from '../../../features/auth/reset-intent.server';
import { authIsConfigured } from '@edition/auth-config.server';
import { routes } from '../../../lib/routes';

// The password reset link opens here. The token moves into a sealed
// cookie and the person lands on the clean reset page.
export async function GET(request: NextRequest) {
  const response = NextResponse.redirect(
    new URL(routes.resetPassword, request.url),
  );
  response.headers.set('Cache-Control', 'no-store');
  response.headers.set('Referrer-Policy', 'no-referrer');
  const parsed = resetTokenSchema.safeParse(
    request.nextUrl.searchParams.get(resetTokenParameter),
  );
  if (!parsed.success || !authIsConfigured()) {
    response.cookies.delete({ name: resetCookieName, path: resetCookiePath });
    return response;
  }
  response.cookies.set(resetCookieName, await sealResetToken(parsed.data), {
    httpOnly: true,
    secure: secureWebCookie(),
    sameSite: 'lax',
    path: resetCookiePath,
    maxAge: resetLifetimeSeconds,
  });
  return response;
}
