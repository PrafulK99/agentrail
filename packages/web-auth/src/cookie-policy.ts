import { z } from 'zod';

export function secureWebCookie() {
  const { protocol, hostname } = new URL(z.url().parse(process.env.WEB_ORIGIN));
  return (
    protocol === 'https:' ||
    !['localhost', '127.0.0.1', '[::1]'].includes(hostname)
  );
}
