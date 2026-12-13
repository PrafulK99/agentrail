import { NextResponse, type NextRequest } from 'next/server';
import { routes } from '../../../lib/routes';
import { invitationCookieName } from '../../../features/invitations/intent.server';

export function GET(request: NextRequest) {
  // This route only discards a consumed invitation intent. It grants no access;
  // the destination establishes its own authenticated organization context.
  const response = NextResponse.redirect(
    new URL(
      request.nextUrl.searchParams.get('resolve') === '1'
        ? routes.home
        : routes.productHome,
      request.url,
    ),
  );
  response.cookies.delete(invitationCookieName);
  response.headers.set('Cache-Control', 'no-store');
  return response;
}
