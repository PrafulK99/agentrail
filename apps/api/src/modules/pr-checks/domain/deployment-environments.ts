/**
 * Which GitHub deployment environments are a repository's production, and
 * which preview environment belongs to the same app.
 *
 * Vercel, which publishes most previews to GitHub, names a repository's one
 * project `Production` and `Preview`, and each project of a monorepo
 * `Production – <project>` and `Preview – <project>` (an en dash between
 * spaces). Read from public repositories on 2026-11-15: `mailer/react-email`
 * has `Production – react-email` and `Preview – react-email` beside
 * `Production – react-email-demo` and `Preview – react-email-demo`;
 * `vercel/commerce` has `Production` and `Preview` beside
 * `Production – commerce-shopify` and `Preview – commerce-shopify`;
 * `dbcloud/dbcloud` has `Production – kb` and `Preview – kb`. A preview is
 * tied to its production by that name and nothing else: GitHub's
 * `original_environment` repeats the name, and Vercel's `payload` is empty.
 */

const PRODUCTION = 'Production';
const PREVIEW = 'Preview';
const PROJECT_SEPARATOR = ' – ';

export function isProductionEnvironment(name: string): boolean {
  return (
    name === PRODUCTION || name.startsWith(`${PRODUCTION}${PROJECT_SEPARATOR}`)
  );
}

/** The preview environment of the same app as a production environment. */
export function previewEnvironmentOf(production: string): string {
  return `${PREVIEW}${production.slice(PRODUCTION.length)}`;
}
