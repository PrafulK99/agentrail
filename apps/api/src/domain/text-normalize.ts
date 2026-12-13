/**
 * Shared text normalization and lightweight extraction utilities used across
 * judging, brand-vault matching, and record previews. Pure.
 */

const CREDENTIAL_ENV_VAR =
  /\b([A-Z][A-Z0-9_]{2,}(?:API_KEY|ACCESS_KEY|TOKEN|SECRET|CLIENT_ID|DSN|ENDPOINT))\b/g;

/** Collapse runs of whitespace into single spaces and trim both ends. */
export function normalizeWhitespace(text: string): string {
  return text.replace(/\s+/gu, ' ').trim();
}

/** Lowercase Unicode letters and digits only, stripping whitespace and punctuation. */
export function compactAlphanumeric(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/** Credential or API-key environment variable identifiers referenced in code or `.env` text. */
export function extractCredentialEnvVars(text: string): Set<string> {
  const vars = new Set<string>();
  for (const match of text.matchAll(CREDENTIAL_ENV_VAR)) {
    const name = match[1];
    if (name !== undefined) vars.add(name);
  }
  return vars;
}

/** Whether a string parses as an absolute `http:` or `https:` URL via WHATWG URL. */
export function isHttpUrl(value: string): boolean {
  const url = URL.parse(value);
  return (
    url !== null && (url.protocol === 'http:' || url.protocol === 'https:')
  );
}
