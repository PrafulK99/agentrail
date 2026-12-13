import type { Assertion, Observation } from '@agentrail/readiness-contracts';
import { assertion, readJson, unavailable } from '../foundations/http.js';
import { boundedTree, object, metadata } from '../api-auth/metadata.js';
export { object };
export function fields(o: Observation, name: string): string[] {
  return o.response.headers
    .filter((h) => h.name.toLowerCase() === name)
    .map((h) => h.value);
}
export function verdict(
  o: Observation,
  reason: string | null,
  id = 'public-metadata',
): Assertion[] {
  const issue = unavailable(o);
  return [
    assertion(
      id,
      issue
        ? 'unverified'
        : reason === null
          ? 'pass'
          : reason === 'absent'
            ? 'not_applicable'
            : /invalid|conflict|mismatch/.test(reason) ||
                (reason === 'metadata.http_failure' &&
                  metadata(o)?.advertised === true &&
                  [404, 410].includes(o.response.status ?? 0))
              ? 'fail'
              : 'unverified',
      issue ?? reason ?? 'public_metadata.valid',
      [o],
    ),
  ];
}
export function decodeJson(
  value: string,
  url = false,
): { value: unknown; text: string } | null {
  if (
    !value ||
    !(
      url
        ? /^[A-Za-z0-9_-]+$/
        : /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/
    ).test(value)
  )
    return null;
  const bytes = base64Bytes(value);
  if (!bytes || encodeBase64(bytes, url) !== value) return null;
  const text = utf8(bytes);
  const parsed = text === null ? null : readJson(text);
  return text !== null && parsed && boundedTree(parsed.value)
    ? { value: parsed.value, text }
    : null;
}
/** Bytes as UTF-8 text, or null when they are not UTF-8. */
function utf8(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (error) {
    // The decoder's words for bytes that are not UTF-8.
    if (error instanceof TypeError) return null;
    throw error;
  }
}
export function publicUrl(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > 2048 || !URL.canParse(v))
    return false;
  const u = new URL(v);
  return (
    ['https:', 'http:'].includes(u.protocol) &&
    !u.username &&
    !u.password &&
    !u.hash
  );
}
export const nonempty = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0;

/** Base64 (or base64url) as bytes, or null when it is not base64. */
export function base64Bytes(value: string): Uint8Array | null {
  try {
    return Uint8Array.from(
      atob(value.replaceAll('-', '+').replaceAll('_', '/')),
      (c) => c.charCodeAt(0),
    );
  } catch (error) {
    if (error instanceof DOMException && error.name === 'InvalidCharacterError')
      return null;
    throw error;
  }
}
export function encodeBase64(value: Uint8Array, url = false): string {
  const base = btoa(Array.from(value, (c) => String.fromCharCode(c)).join(''));
  return url
    ? base.replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
    : base;
}
