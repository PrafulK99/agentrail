import { foundationCopy } from '../../copy/foundation';
import { BrandLogo } from './sidebar-chrome';

import type { ReactNode } from 'react';

export function DesktopViewport({ children }: { children: ReactNode }) {
  return (
    <>
      <main
        className="desktop-notice p-8"
        aria-live="polite"
        aria-atomic="true"
      >
        <div className="max-w-md space-y-4">
          <BrandLogo />
          <div
            role="heading"
            aria-level={1}
            className="text-headline font-semibold"
          >
            {foundationCopy.viewport.title}
          </div>
          <p className="text-body text-muted-foreground">
            {foundationCopy.viewport.description}
          </p>
        </div>
      </main>
      <div className="desktop-content">{children}</div>
    </>
  );
}
