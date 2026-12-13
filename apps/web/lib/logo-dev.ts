import { urlOf, websiteHost } from '@agentrail/contracts/site';

// logo.dev serves a company's mark by its domain. The publishable key is
// public by design; without it, callers show the company's initial instead.
// `fallback=404` fails the image for an unknown domain, so that same initial
// stands in rather than logo.dev's generated monogram.

// Names that are not a public website. Sending one to logo.dev would publish it.
const PRIVATE_HOST =
  /(?:^|\.)(?:local|localhost|internal|localdomain|intranet|lan|corp|home|test|invalid|example|onion|arpa)$/i;

function publicHost(host: string): string | undefined {
  if (host.includes(':') || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host))
    return undefined;
  if (PRIVATE_HOST.test(host)) return undefined;
  return host;
}

// A host we can ask logo.dev for, or nothing when the field is not a public
// website. Read with the API's own website rule (`urlOf`, `websiteHost`):
// an http or https address whose host names a domain.
export function domainOf(website: string): string | undefined {
  const trimmed = website.trim();
  if (!trimmed || /\s/.test(trimmed)) return undefined;
  const url = urlOf(trimmed);
  if (url === null || (url.protocol !== 'http:' && url.protocol !== 'https:'))
    return undefined;
  const host = websiteHost(url.hostname);
  return host === null ? undefined : publicHost(host);
}

export function logoDevUrl(domain: string, size: number): string | undefined {
  const token = process.env.NEXT_PUBLIC_LOGO_DEV_TOKEN;
  if (!token) return undefined;
  const params = new URLSearchParams({
    token,
    size: String(size),
    format: 'png',
    retina: 'true',
    fallback: '404',
  });
  return `https://img.logo.dev/${encodeURIComponent(domain)}?${params.toString()}`;
}
