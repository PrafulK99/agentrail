import { SIMULATION_RUN_TOKEN_PREFIX } from '@agentrail/simulation-tokens';
import { findSecrets } from '@agentrail/simulation-tokens/found-secrets';

/**
 * The secrets text from a setup sandbox or a developer's run must not carry, checked on the raw text
 * before anything parses it: a parse drops unknown keys, so a secret under
 * one would be dropped unseen instead of refused. One helper for the
 * runner's `report.json` (here), the publish filter's files and commit
 * messages, and the Local Runner's report:
 *
 * - `found_secret`: a value in a known secret's shape, by `findSecrets`
 *   (`@agentrail/simulation-tokens/found-secrets`), never by entropy, which
 *   would refuse a commit SHA;
 * - `run_token`: the run token's prefix, `sk-argus-`;
 * - `secret_marker`: `[argus-secret`, what masking leaves where a secret was,
 *   which would carry Argus's name into a customer's pull request;
 * - `source_secret`: a journey source's secret in the shape it is minted in
 *   (`mintSourceSecret`: `ajs_` and 43 base64url characters), so a
 *   placeholder such as `ajs_your_secret_here` passes; the browser key's
 *   `ajp_` is public;
 * - `hash_key`: the workspace's hash key, which the API holds although the
 *   sandbox never had it.
 *
 * It answers which kinds it found and never the values, so a caller cannot
 * log or store one.
 */

export type SetupSecretKind =
  'found_secret' | 'run_token' | 'secret_marker' | 'source_secret' | 'hash_key';

const SECRET_MARKER = '[argus-secret';
/**
 * `ajs_` and 256 random bits in base64url. No `\b` after it: a secret may
 * end in `-`, a non-word character, where a trailing `\b` would miss it.
 */
const SOURCE_SECRET = /\bajs_[A-Za-z0-9_-]{43}/u;

export async function findSetupSecrets(
  text: string,
  known: { readonly hashKey: string },
): Promise<SetupSecretKind[]> {
  const found: SetupSecretKind[] = [];
  if ((await findSecrets(text)).length > 0) found.push('found_secret');
  if (text.includes(SIMULATION_RUN_TOKEN_PREFIX)) found.push('run_token');
  if (text.includes(SECRET_MARKER)) found.push('secret_marker');
  if (SOURCE_SECRET.test(text)) found.push('source_secret');
  if (known.hashKey.length > 0 && text.includes(known.hashKey))
    found.push('hash_key');
  return found;
}

/**
 * The secrets a JSON document holds, as written and as it reads once
 * decoded: the raw text is scanned as `findSetupSecrets`
 * scans it, so the scan does not rest on a parse; then, when the text
 * parses, every key and string value at any depth, those the report's
 * schema would drop included, decoded and joined with real line breaks. A
 * secret behind a JSON escape (`\u0061js_…`) or right after an escaped
 * line break (`"Done.\nghp_…"`, where `n` sits before the secret and no
 * word boundary does) is found the same as one written plainly. Answers
 * the union of the kinds found, never the values.
 *
 * For JSON that is parsed and then stored or used as parsed: the runner's
 * `report.json` and the Local Runner's report. Not for a repository's own
 * `.json` or `.jsonc` file pushed as its bytes, where a duplicate key's
 * shadowed value or a JSONC comment is in the bytes but in no parsed value:
 * those are file contents, scanned as text with `findSetupSecrets`.
 */
export async function findJsonSecrets(
  text: string,
  known: { readonly hashKey: string },
): Promise<SetupSecretKind[]> {
  const found = new Set(await findSetupSecrets(text, known));
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error: unknown) {
    // Not JSON: there is nothing decoded to read, and the raw scan stands.
    // Whoever parses it next answers the parse error.
    if (error instanceof SyntaxError) return [...found];
    throw error;
  }
  for (const kind of await findSetupSecrets(stringsOf(value).join('\n'), known))
    found.add(kind);
  return [...found];
}

/**
 * Every key and string value in a parsed JSON value, at any depth, walked
 * with a stack of its own rather than by recursion: a report nested
 * thousands deep, which `JSON.parse` takes, cannot overflow the call stack,
 * and each string is pushed once, so the walk is linear in the value.
 */
function stringsOf(value: unknown): string[] {
  const out: string[] = [];
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const next = pending.pop();
    if (typeof next === 'string') out.push(next);
    else if (Array.isArray(next)) for (const item of next) pending.push(item);
    else if (next !== null && typeof next === 'object')
      for (const [key, inner] of Object.entries(next)) {
        out.push(key);
        pending.push(inner);
      }
  }
  return out;
}
