import { NextResponse, type NextRequest } from 'next/server';
import { secureWebCookie } from '@agentrail/web-auth/cookie-policy';
import {
  invitationIntentSchema,
  invitationCookieName,
  invitationTokenParameter,
  invitationLifetimeSeconds,
  sealInvitation,
} from '../../../features/invitations/intent.server';
import { authIsConfigured } from '@edition/auth-config.server';
import { routes } from '../../../lib/routes';
export async function GET(request: NextRequest) {
  const response = NextResponse.redirect(
    new URL(routes.acceptInvitation, request.url),
  );
  response.headers.set('Cache-Control', 'no-store');
  response.headers.set('Referrer-Policy', 'no-referrer');
  const parsed = invitationIntentSchema.shape.token.safeParse(
    request.nextUrl.searchParams.get(invitationTokenParameter),
  );
  if (!parsed.success || !authIsConfigured()) {
    response.cookies.delete(invitationCookieName);
    return response;
  }
  response.cookies.set(
    invitationCookieName,
    await sealInvitation(parsed.data),
    {
      httpOnly: true,
      secure: secureWebCookie(),
      sameSite: 'lax',
      path: '/',
      maxAge: invitationLifetimeSeconds,
    },
  );
  return response;
}
