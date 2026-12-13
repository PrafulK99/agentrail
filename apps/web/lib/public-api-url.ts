import 'server-only';

export function publicApiUrl() {
  if (process.env.API_PUBLIC_URL)
    return new URL(process.env.API_PUBLIC_URL).origin;
  return process.env.WEB_ORIGIN
    ? new URL('/api', process.env.WEB_ORIGIN).href
    : '/api';
}
