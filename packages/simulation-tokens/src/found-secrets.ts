import { lintSource } from '@secretlint/core';
import { rules as presetRules } from '@secretlint/secretlint-rule-preset-recommend';
import type { SecretLintRuleCreator } from '@secretlint/types';

import { byLength } from './secret-marker.js';

/**
 * Secrets a run's record holds that nobody told the runner about: a key the
 * agent created in the product and printed, a product login's JWT in a page
 * it saved, a token for another service it found. The assignment's
 * `secretValues` are what the run was given; these are what it picked up.
 *
 * Found by shape, never by guessing: secretlint's recommended rules (a
 * maintained set of provider formats -- GitHub, Slack, npm, Anthropic,
 * OpenAI, private keys, a database connection string's password, and more),
 * and three shapes of our own that set lacks -- a JWT, an AgentMail key
 * (`am_us_…`, seen in prod run records on 2026-11-23), and the password in
 * any URL that carries one (`https://user:pass@example.com`). No entropy rule: a
 * commit SHA, a UUID or a lockfile hash would be taken for a secret, and
 * masking it breaks the diff and the archive.
 *
 * Only values the marker may replace everywhere are returned (`byLength`'s
 * global list, 14 bytes or more): each is then masked in every file of the
 * record, wherever it appears. A shorter one is masked nowhere.
 */

/** Header JSON, then payload JSON, then a signature: all base64url. */
const JWT = /\beyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]{16,}/gu;

/** AgentMail's API keys: `am_`, a two-letter region, then the key. */
const AGENTMAIL_KEY = /\bam_[a-z]{2}_[A-Za-z0-9]{16,}/gu;

const OWN_SHAPES = [JWT, AGENTMAIL_KEY];

/** A URL's `user:password@`, the password captured as written. */
// RFC 3986 userinfo holds no `?` or `#`: a query that holds an `@`
// (`host:3000?next=jane@example.com`) is not a password.
const URL_PASSWORD =
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/?#"'<>]+:([^\s@/?#"'<>]+)@/giu;

// The preset bundles its rules and ships no dependencies, so its
// declaration's imports of `@secretlint/types` resolve to nothing: the type
// is restated from that package, which is installed beside it.
const recommended = presetRules as unknown as SecretLintRuleCreator[];

/**
 * Every rule of the preset but `filter-comments`, each on its own: that rule
 * turns detection off after a `secretlint-disable` comment, and a record's
 * text -- a customer's diff, a page the agent saved -- is not ours to let
 * decide what is found. Registered rule by rule because the preset itself
 * registers every rule whatever it is told.
 */
const RULES = recommended
  .filter(
    (rule) => rule.meta.id !== '@secretlint/secretlint-rule-filter-comments',
  )
  .map((rule) => ({ id: rule.meta.id, rule }));

/**
 * A URL's password as written and, when it is percent-encoded, decoded: a
 * tool may print either. One that does not decode (`100%sure`) is only as
 * written.
 */
function passwordForms(written: string): string[] {
  try {
    const decoded = decodeURIComponent(written);
    return decoded === written ? [written] : [written, decoded];
  } catch (error: unknown) {
    if (!(error instanceof URIError)) throw error;
    return [written];
  }
}

/**
 * A connection string's password, up to its `@`: a database client reads
 * userinfo to the `@` or `/`, so `?` and `#` are part of it. Used only on
 * what secretlint already flagged as a connection string.
 */
const CONNECTION_PASSWORD = /:\/\/[^\s:@/]+:([^\s@/]+)@/u;

/**
 * What secretlint flagged, as the secret alone: a connection string is
 * flagged whole, and only its password is secret -- the host is what a
 * person reading the record needs.
 */
function secretsOf(flagged: string): string[] {
  const password = CONNECTION_PASSWORD.exec(flagged)?.[1];
  return password === undefined ? [flagged] : passwordForms(password);
}

/**
 * A value found inside a JSON string, as it is when unescaped: a private
 * key printed in `stream.jsonl` holds `\n` where the file in the archive
 * holds a line break. The marker escapes a value itself; it never unescapes.
 */
function withUnescaped(value: string): string[] {
  if (!value.includes('\\')) return [value];
  try {
    const unescaped = JSON.parse(`"${value}"`) as string;
    return unescaped === value ? [value] : [value, unescaped];
  } catch (error: unknown) {
    if (!(error instanceof SyntaxError)) throw error;
    return [value];
  }
}

/**
 * Every secret `text` holds, by shape. Binary content is passed decoded as
 * `latin1`, so every byte is one character and an ASCII token reads as
 * itself; the caller turns what is found back into its text.
 */
export async function findSecrets(text: string): Promise<string[]> {
  const found: string[] = [];
  for (const shape of OWN_SHAPES) {
    for (const match of text.matchAll(shape)) found.push(match[0]);
  }
  for (const match of text.matchAll(URL_PASSWORD)) {
    if (match[1] !== undefined) found.push(...passwordForms(match[1]));
  }
  const linted = await lintSource({
    source: { filePath: 'record', content: text, contentType: 'text' },
    options: { config: { rules: RULES } },
  });
  for (const message of linted.messages) {
    found.push(...secretsOf(text.slice(...message.range)));
  }
  return byLength(found.flatMap(withUnescaped)).global;
}

/** What an `Authorization` value can begin with that is a scheme, not a key. */
const SCHEME_WORDS = new Set(['bearer', 'basic', 'token']);

/** Headers that carry a key whole, with no scheme. */
const KEY_HEADERS = new Set(['x-api-key', 'api-key']);

function authorizationCredentials(value: string): string[] {
  const trimmed = value.trim();
  const space = trimmed.indexOf(' ');
  if (space === -1) {
    return SCHEME_WORDS.has(trimmed.toLowerCase()) ? [] : [trimmed];
  }
  const scheme = trimmed.slice(0, space).toLowerCase();
  const credential = trimmed.slice(space + 1).trim();
  if (credential === '') return [];
  if (scheme !== 'basic') return [credential];
  const decoded = Buffer.from(credential, 'base64').toString('utf8');
  const colon = decoded.indexOf(':');
  return colon === -1
    ? [credential]
    : [credential, decoded.slice(0, colon), decoded.slice(colon + 1)];
}

/**
 * The credentials a recorded request's headers carry, as the proxy's
 * `seen_credentials.py` reads them while a run is live: what follows the
 * scheme of an `Authorization` or `Proxy-Authorization` value (the whole
 * value when it has none), and for `Basic` the login and password it decodes
 * to; an `X-Api-Key` or `Api-Key` value whole. For a record stored before
 * the proxy marked these headers, read back from its `network.jsonl`. Only
 * those the marker may replace everywhere.
 */
export function credentialsInHeaders(
  headers: Readonly<Record<string, string>>,
): string[] {
  const found: string[] = [];
  for (const [name, value] of Object.entries(headers)) {
    const key = name.toLowerCase();
    if (key === 'authorization' || key === 'proxy-authorization') {
      // Repeated headers are stored joined with ", " (addon.py `headers_of`).
      for (const one of value.split(', ')) {
        found.push(...authorizationCredentials(one));
      }
    } else if (KEY_HEADERS.has(key)) {
      found.push(value.trim());
    }
  }
  return byLength(found).global;
}
