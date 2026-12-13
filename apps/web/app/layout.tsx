import { publicApiUrl } from '../lib/public-api-url';
import { withSession } from '@edition/auth-adapter';
import { authIsConfigured } from '@edition/auth-config.server';
import { foundationCopy } from '../copy/foundation';

import type { Metadata } from 'next';
import type { ReactNode } from 'react';

import { DesktopViewport } from '../components/layout/desktop-viewport';
import { AgentrailScript } from '../lib/analytics/agentrail-script';

import { chakraPetch, outfit } from './fonts';
import { Providers } from './providers';
import './globals.css';

export const dynamic = 'force-dynamic';

export function generateMetadata(): Metadata {
  return {
    // www.agentrail.co is the page that should rank for the brand. This app
    // stays out of search, including login URLs that carry a tracking query.
    metadataBase: process.env.WEB_ORIGIN
      ? new URL(process.env.WEB_ORIGIN)
      : null,
    title: {
      default: foundationCopy.app.name,
      template: `%s · ${foundationCopy.app.name}`,
    },
    description: foundationCopy.app.description,
    robots: { index: false, follow: false },
  };
}

export default async function RootLayout({
  children,
}: Readonly<{ children: ReactNode }>) {
  const auth = authIsConfigured() ? await withSession() : { user: null };
  const initialAuth = auth.user
    ? {
        user: auth.user,
        sessionId: auth.sessionId,
        ...(auth.organizationId ? { organizationId: auth.organizationId } : {}),
      }
    : { user: null };
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${outfit.variable} ${chakraPetch.variable}`}
    >
      <body>
        <Providers apiUrl={publicApiUrl()} initialAuth={initialAuth}>
          <DesktopViewport>{children}</DesktopViewport>
        </Providers>
        <AgentrailScript />
      </body>
    </html>
  );
}
