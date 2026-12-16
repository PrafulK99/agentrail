import { resolve } from 'node:path';
import type { NextConfig } from 'next';
import {
  posthogProjectKey,
  posthogProxyRewrites,
} from './lib/analytics/posthog';

const nextConfig: NextConfig = {
  output: 'standalone',
  outputFileTracingRoot:
    process.env.AGENTRAIL_WORKSPACE_ROOT ??
    resolve(import.meta.dirname, '../..'),
  transpilePackages: ['@agentrail/ui', '@agentrail/web-auth'],
  // PostHog ingestion paths end in a slash. Next would otherwise 308 them and
  // drop the POST body before the `/relay` rewrite runs.
  skipTrailingSlashRedirect: true,
  experimental: {
    staleTimes: {
      dynamic: 30,
    },
  },
  // Overview moved into Settings; older links and bookmarks still land there.
  redirects() {
    return Promise.resolve([
      {
        source: '/overview',
        destination: '/organization',
        permanent: false,
      },
    ]);
  },
  rewrites() {
    return Promise.resolve({
      beforeFiles: posthogProjectKey() ? posthogProxyRewrites() : [],
    });
  },
  headers() {
    return Promise.resolve([
      {
        // Crawlers have to be allowed to fetch the page (see app/robots.ts)
        // so they can see this and drop URLs they already indexed.
        source: '/:path*',
        headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow' }],
      },
      {
        source: '/invitations/:path*',
        headers: [
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'Cache-Control', value: 'private, no-store' },
        ],
      },
      {
        // The approval page grants an app access, so no other page may frame
        // it and click through it (RFC 9700 §4.16); `:path*` matches /connect
        // itself too.
        source: '/connect/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'Cache-Control', value: 'private, no-store' },
        ],
      },
      {
        // A vendor returns here with its code and the connect state in the
        // address. The page takes them off once setup progress is read; until
        // then no request it makes may carry them in Referer, and no cache
        // may keep the page.
        source: '/integrations/callback/:path*',
        headers: [
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'Cache-Control', value: 'private, no-store' },
        ],
      },
      {
        source: '/:path(reset-password|verify-email)',
        headers: [
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'Cache-Control', value: 'private, no-store' },
        ],
      },
    ]);
  },
};

export default nextConfig;
