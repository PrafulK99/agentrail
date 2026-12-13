/**
 * A browser source's public key only (`ajp_`): it goes into every page, so a
 * source secret must never be put here. The tag stays off without one.
 */
export function agentrailBrowserKey(): string | undefined {
  const key = process.env.NEXT_PUBLIC_AGENTRAIL_BROWSER_KEY?.trim();
  if (!key || !key.startsWith('ajp_')) return undefined;
  return key;
}
