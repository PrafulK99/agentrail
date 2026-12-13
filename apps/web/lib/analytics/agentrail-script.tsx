import Script from 'next/script';

import { agentrailBrowserKey } from './agentrail';

/**
 * Agentrail's own browser script on the app's pages, sending to Agentrail's
 * own journeys. It comes from the API, which also collects what it sends, and
 * the API's calls carry the page's trace. Behaviour is on, so the linker
 * reads who drove each page (timing only, never what is typed); the
 * fingerprint stays off, since nothing here asks for consent. The session
 * is shared across the domain `NEXT_PUBLIC_AGENTRAIL_SESSION_DOMAIN` names,
 * so the website's and the app's pages are one visit.
 */
export function AgentrailScript() {
  const key = agentrailBrowserKey();
  const webOrigin = process.env.WEB_ORIGIN;
  if (!key || !webOrigin) return null;
  const origin = new URL(webOrigin).origin;
  const sessionDomain =
    process.env.NEXT_PUBLIC_AGENTRAIL_SESSION_DOMAIN?.trim() || undefined;
  return (
    <Script
      src="/api/agentrail.js"
      data-collector={`${origin}/api/ingest/browser`}
      data-key={key}
      data-first-party={origin}
      data-behaviour="on"
      {...(sessionDomain ? { 'data-session-domain': sessionDomain } : {})}
    />
  );
}
