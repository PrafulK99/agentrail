import { NextResponse, type NextRequest } from 'next/server';
import {
  connectCookieName,
  connectRequestOf,
} from '../../../features/connect/return.server';
import { authIsConfigured } from '@edition/auth-config.server';
import { routes } from '../../../lib/routes';

/**
 * Where a sign-in, sign-up or setup that set out from an approval lands: back
 * on that approval, once. It grants nothing; the approval page establishes its
 * own signed-in person.
 */
export async function GET(request: NextRequest) {
  const pending = authIsConfigured()
    ? await connectRequestOf(request.cookies.get(connectCookieName)?.value)
    : null;
  const response = NextResponse.redirect(
    new URL(pending ? routes.connect(pending) : routes.home, request.url),
  );
  response.cookies.delete(connectCookieName);
  response.headers.set('Cache-Control', 'no-store');
  return response;
}
