export type ResourceIdentityInput = Readonly<{
  url: string;
  method: string;
  representation: string | null;
  protocol?: string | null;
}>;

/** A resource address that is not a web address: the caller's bug. */
export class ResourceUrlError extends Error {
  override readonly name = 'ResourceUrlError';
}

/** Comparison identity only; persisted settings and finding identities stay frozen. */
export function canonicalHttpUrl(input: string): string {
  const url = new URL(input);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ResourceUrlError(
      'Comparing resource addresses failed: the address does not use HTTP or HTTPS',
    );
  }
  url.hash = '';
  return url.href;
}

export function canonicalResourceIdentity(
  input: ResourceIdentityInput,
): string {
  const url = canonicalHttpUrl(input.url);

  return JSON.stringify([
    input.method.trim().toUpperCase(),
    url,
    normalizeVariant(input.representation),
    normalizeVariant(input.protocol ?? null),
  ]);
}

function normalizeVariant(value: string | null): string | null {
  return value === null ? null : value.trim();
}
