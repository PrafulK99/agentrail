'use client';

import { foundationCopy } from '../copy/foundation';

import { routes } from '../lib/routes';

// Root failures must remain usable without app styles, UI primitives, or providers.
const fallbackStyles = `
  html { color-scheme: light; background: #f4f6f8; color: #0f1419; }
  body { margin: 0; font-family: ui-sans-serif, system-ui, sans-serif; font-weight: 500; }
  .failure-content { display: none; }
  .failure-notice { display: grid; min-height: 100dvh; place-items: center; }
  .failure-copy { max-width: 40rem; padding: 2rem; }
  .failure-brand { display: flex; align-items: center; gap: .5rem; margin: 0 0 1.25rem; font-size: 1.125rem; font-weight: 600; letter-spacing: -0.02em; }
  .failure-brand img { height: 2rem; width: auto; }
  h1 { font-size: 1.25rem; line-height: 1.2; }
  p { font-size: 13px; line-height: 1.6; }
  .failure-actions { display: flex; gap: 1rem; align-items: center; }
  button, a { font: inherit; color: inherit; }
  button { padding: .5rem .75rem; border: 1px solid #52606d; border-radius: 4px; background: #ffffff; cursor: pointer; }
  a { text-underline-offset: .2em; }
  button:focus-visible, a:focus-visible { outline: 2px solid #101a38; outline-offset: 4px; }
  @media (min-width: 1024px) {
    .failure-content { display: grid; min-height: 100dvh; place-items: center; }
    .failure-notice { display: none; }
  }
`;

export default function GlobalError({
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  return (
    <html lang="en">
      <head>
        <title>{foundationCopy.globalError.title}</title>
        <meta name="robots" content="noindex, nofollow" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <style>{fallbackStyles}</style>
      </head>
      <body>
        <main className="failure-notice">
          <div className="failure-copy">
            <p className="failure-brand">
              <img
                src="/logo/full-logo-dark.svg"
                alt={foundationCopy.app.name}
              />
            </p>
            <h1>{foundationCopy.viewport.title}</h1>
            <p>{foundationCopy.viewport.description}</p>
          </div>
        </main>
        <main className="failure-content">
          <div className="failure-copy">
            <p className="failure-brand">
              <img
                src="/logo/full-logo-dark.svg"
                alt={foundationCopy.app.name}
              />
            </p>
            <h1>{foundationCopy.globalError.title}</h1>
            <p>{foundationCopy.globalError.description}</p>
            <div className="failure-actions">
              <button onClick={retry}>{foundationCopy.actions.retry}</button>
              <a href={routes.home}>{foundationCopy.actions.home}</a>
            </div>
          </div>
        </main>
      </body>
    </html>
  );
}
