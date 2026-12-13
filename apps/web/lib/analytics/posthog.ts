import type { ConfigDefaults, PostHogConfig } from 'posthog-js';

/** First-party proxy path. Same path the marketing site uses. */
export const POSTHOG_PROXY_PATH = '/relay';

export const POSTHOG_UI_HOST = 'https://us.posthog.com';
export const POSTHOG_API_HOST = 'https://us.i.posthog.com';
export const POSTHOG_ASSETS_HOST = 'https://us-assets.i.posthog.com';

/** Config vintage the marketing site pins in its snippet. */
export const POSTHOG_DEFAULTS = '2026-05-30' satisfies ConfigDefaults;

/**
 * Project token only. A personal key (`phx_`) must never reach the browser.
 * Analytics stays off when the token is missing.
 */
export function posthogProjectKey(): string | undefined {
  const key = process.env.NEXT_PUBLIC_POSTHOG_KEY?.trim();
  if (!key || !key.startsWith('phc_')) return undefined;
  return key;
}

export function posthogInitOptions(): Partial<PostHogConfig> {
  return {
    api_host: POSTHOG_PROXY_PATH,
    ui_host: POSTHOG_UI_HOST,
    defaults: POSTHOG_DEFAULTS,
    person_profiles: 'identified_only',
  };
}

/** Ingestion rewrites. Static and array assets must precede the catch-all. */
export function posthogProxyRewrites(): {
  source: string;
  destination: string;
}[] {
  return [
    {
      source: `${POSTHOG_PROXY_PATH}/static/:path*`,
      destination: `${POSTHOG_ASSETS_HOST}/static/:path*`,
    },
    {
      source: `${POSTHOG_PROXY_PATH}/array/:path*`,
      destination: `${POSTHOG_ASSETS_HOST}/array/:path*`,
    },
    {
      source: `${POSTHOG_PROXY_PATH}/:path*`,
      destination: `${POSTHOG_API_HOST}/:path*`,
    },
  ];
}
