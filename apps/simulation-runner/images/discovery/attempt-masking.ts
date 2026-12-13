/**
 * Which secret values a brand discovery attempt's record masks, and where
 * (runtime LLD 5.1, "How the brand discovery recorder masks a value, by its
 * length", decided 2026-11-20).
 *
 * The runner's marker replaces by exact bytes in every text file. That is
 * right for a long value and wrong for a short one: `null` on that list
 * would break every JSON `null`, `api` would turn `api.mailer.example` into
 * `###.mailer.example`. So:
 * - a value of 14 bytes or more goes on the global list (`markSecrets`);
 * - a shorter one is masked in place only, in a record line's own fields:
 *   inside a header's or cookie's value, in a request or response body
 *   field whose value is exactly it (JSON or form-encoded), in any field
 *   whose value is exactly it (what the agent wrote or typed, in the stream,
 *   the session files and the CDP log), inside the `read_mail` answers
 *   the recorder gave, and as a query parameter's whole value in any URL a
 *   field holds (a key supplied as `?api_key=…`, in the request's URL, a
 *   page's address or a command the agent ran).
 *
 * A code read from mail is found here too: a word with a digit in a
 * `read_mail` answer that the agent then wrote or sent as a whole field. A
 * link's long token in a mail joins the global list. A report's closed
 * values (an enum's options, such as `method: "password"`) are never masked
 * in the report sent: a closed value is never a secret.
 *
 * Pure: the recorder hands it text. The length rule is the secret marker's
 * own (`byLength`, `@agentrail/simulation-tokens`), shared with a run's saved
 * sign-in state.
 */

import { byLength, SHORTEST_GLOBAL_BYTES } from '@agentrail/simulation-tokens';

const HEADER_KEYS = new Set(['headers']);
const COOKIE_NAMES = new Set(['cookie', 'set-cookie', 'authorization']);

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hashes(value: string): string {
  return '#'.repeat(value.length);
}

function maskWithin(text: string, short: readonly string[]): string {
  let masked = text;
  for (const value of short) masked = masked.split(value).join(hashes(value));
  return masked;
}

/** A character that could continue a key: the value is longer than the secret. */
const KEY_GOES_ON = String.raw`[A-Za-z0-9_~%+\-]`;

function escaped(value: string): string {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);
}

/**
 * A pattern for a short secret as a query parameter's whole value: after
 * `?name=` or `&name=`, as written or percent-encoded, and not followed by a
 * character that could continue a key. So the key is found before any
 * separator the text uses (`)` in markdown, `.` ending a sentence, `|` in a
 * shell, `\"` in JSON written inside a string), and a longer value that
 * starts with it is left.
 */
function queryPattern(short: readonly string[]): RegExp | undefined {
  const forms = new Set<string>();
  for (const value of short) {
    forms.add(value);
    forms.add(encodeURIComponent(value));
  }
  if (forms.size === 0) return undefined;
  const alternatives = [...forms]
    .sort((a, b) => b.length - a.length)
    .map(escaped)
    .join('|');
  return new RegExp(
    String.raw`([?&][^=&#\s"'<>]+=)(${alternatives})(?!${KEY_GOES_ON})`,
    'gu',
  );
}

/** One pattern per list of short values: `maskJsonLines` hands one list to every line. */
const patterns = new WeakMap<readonly string[], RegExp | undefined>();

function patternFor(short: readonly string[]): RegExp | undefined {
  if (!patterns.has(short)) patterns.set(short, queryPattern(short));
  return patterns.get(short);
}

/** A query parameter's value in a URL, up to the next separator. */
const QUERY_VALUE = /([?&][^=&#\s"'<>]+=)([^&#\s"'<>]+)/gu;

/** A query value as sent: percent-decoded where it decodes. */
function decoded(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch (error) {
    // A stray `%` that starts no escape: the value is as written.
    if (error instanceof URIError) return value;
    throw error;
  }
}

/**
 * Every query parameter in a text whose whole value is a short secret,
 * masked, in two passes: the secret itself after `?name=`, whatever follows
 * it; and a value up to a separator whose decoding is the secret, however
 * it was encoded (`%21` for `!`, `%7E` for `~`, lowercase hex).
 */
function maskQuery(
  text: string,
  short: readonly string[],
  exact: ReadonlySet<string>,
): string {
  const pattern = patternFor(short);
  if (pattern === undefined || !text.includes('=')) return text;
  return text
    .replaceAll(
      pattern,
      (_whole, name: string, value: string) => `${name}${hashes(value)}`,
    )
    .replaceAll(QUERY_VALUE, (whole, name: string, value: string) =>
      exact.has(decoded(value)) ? `${name}${hashes(value)}` : whole,
    );
}

/** A body that is JSON or a form, with each field exactly a short value masked. */
function maskBody(text: string, short: ReadonlySet<string>): string {
  const trimmed = text.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (error) {
      if (error instanceof SyntaxError) return text;
      throw error;
    }
    const walked = walkExact(parsed, short);
    return walked.changed ? JSON.stringify(walked.value) : text;
  }
  if (/^[^\s=&]+=[^\s]*(&[^\s=&]+=[^\s]*)*$/u.test(trimmed)) {
    const form = new URLSearchParams(trimmed);
    let changed = false;
    for (const [name, value] of [...form.entries()])
      if (short.has(value)) {
        form.set(name, hashes(value));
        changed = true;
      }
    return changed ? form.toString() : text;
  }
  return text;
}

/** Every string field whose value is exactly a short value, masked. */
function walkExact(
  value: unknown,
  short: ReadonlySet<string>,
): { readonly value: unknown; readonly changed: boolean } {
  if (typeof value === 'string')
    return short.has(value)
      ? { value: hashes(value), changed: true }
      : { value, changed: false };
  if (Array.isArray(value)) {
    const walked = value.map((item: unknown) => walkExact(item, short));
    const changed = walked.some((item) => item.changed);
    return {
      value: changed ? walked.map((item) => item.value) : value,
      changed,
    };
  }
  if (isObject(value)) {
    let changed = false;
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      const walked = walkExact(item, short);
      changed ||= walked.changed;
      out[key] = walked.value;
    }
    return { value: changed ? out : value, changed };
  }
  return { value, changed: false };
}

/** One record line, its short values masked in place; other lines as they were. */
export function maskLine(
  line: string,
  short: readonly string[],
  mailAnswers: ReadonlySet<string>,
): string {
  if (short.length === 0 || line.trim() === '') return line;
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch (error) {
    // A line that is not JSON (a torn last line) holds no field to mask.
    if (error instanceof SyntaxError) return line;
    throw error;
  }
  const exact = new Set(short);
  const seen = { changed: false };
  const walk = (value: unknown, key: string, inHeaders: boolean): unknown => {
    if (typeof value === 'string') {
      let masked = value;
      if (exact.has(value)) masked = hashes(value);
      else if (inHeaders || COOKIE_NAMES.has(key.toLowerCase()))
        masked = maskWithin(value, short);
      else if (mailAnswers.has(value)) masked = maskWithin(value, short);
      else if (key === 'body' || key === 'text')
        masked = maskBody(value, exact);
      masked = maskQuery(masked, short, exact);
      if (masked !== value) seen.changed = true;
      return masked;
    }
    if (Array.isArray(value))
      return value.map((item: unknown) => walk(item, key, inHeaders));
    if (isObject(value)) {
      const out: Record<string, unknown> = {};
      for (const [name, item] of Object.entries(value))
        out[name] = walk(item, name, inHeaders || HEADER_KEYS.has(name));
      return out;
    }
    return value;
  };
  const walked = walk(parsed, '', false);
  return seen.changed ? JSON.stringify(walked) : line;
}

/** A text file of JSON lines, each masked in place. */
export function maskJsonLines(
  text: string,
  short: readonly string[],
  mailAnswers: ReadonlySet<string>,
): string {
  return text
    .split('\n')
    .map((line) => maskLine(line, short, mailAnswers))
    .join('\n');
}

/** Every string value anywhere in a text file of JSON lines. */
function stringsIn(text: string): Set<string> {
  const found = new Set<string>();
  const walk = (value: unknown): void => {
    if (typeof value === 'string') {
      found.add(value);
      const trimmed = value.trim();
      // A request body or a tool's arguments, written as JSON text.
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try {
          walk(JSON.parse(trimmed));
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
        }
      } else if (trimmed.includes('=') && !/\s/u.test(trimmed))
        for (const field of new URLSearchParams(trimmed).values())
          found.add(field);
    } else if (Array.isArray(value)) value.forEach(walk);
    else if (isObject(value)) Object.values(value).forEach(walk);
  };
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    try {
      walk(JSON.parse(line));
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  return found;
}

/**
 * The secrets mail handed the agent: each word of a mail's text that the
 * agent then wrote or sent as a whole field (a code), and each long query
 * value of a link in a mail (a link's token).
 */
export function secretsFromMail(
  mailTexts: readonly string[],
  recordTexts: readonly string[],
): string[] {
  const found = new Set<string>();
  const used = new Set<string>();
  for (const text of recordTexts)
    for (const value of stringsIn(text)) used.add(value);
  for (const text of mailTexts) {
    // A code has a digit: every code measured does, and a plain word the
    // agent also wrote ("password" in a reset mail and the report's
    // `method`) is no secret.
    for (const word of text.split(/[^\p{L}\p{N}-]+/u))
      if (/\p{N}/u.test(word) && used.has(word)) found.add(word);
    for (const link of text.match(/https?:\/\/\S+/gu) ?? []) {
      if (!URL.canParse(link)) continue;
      for (const value of new URL(link).searchParams.values())
        if (Buffer.byteLength(value) >= SHORTEST_GLOBAL_BYTES) found.add(value);
    }
  }
  return [...found];
}

/**
 * A response body's field that holds a session or access token, by name,
 * lowercased with `_` and `-` removed: `access_token`, `accessToken` and
 * `access-token` are one name.
 */
const TOKEN_FIELDS = new Set([
  'token',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'jwt',
  'sessiontoken',
]);
/** A JSON Web Token: three base64url parts, the first a JSON header. */
const JWT_SHAPE = /^eyJ[\w-]*\.[\w-]+\.[\w-]*$/u;

/**
 * The tokens a product handed back in a response body (a sign-in's
 * `{"token": "eyJ…"}`): each JSON field named for a token, and each
 * JWT-shaped value under a field whose name ends in "token". The proxy keeps
 * bodies on the product's hosts, and a failed response's (400 or above) on
 * any host. A token the agent never sends again is seen nowhere else. Each
 * is masked by its length, as every value is.
 */
export function tokensInResponses(network: string): string[] {
  const found = new Set<string>();
  const walk = (value: unknown, key: string): void => {
    if (typeof value === 'string') {
      const name = key.toLowerCase().replaceAll(/[_-]/gu, '');
      if (
        value !== '' &&
        (TOKEN_FIELDS.has(name) ||
          (name.endsWith('token') && JWT_SHAPE.test(value)))
      )
        found.add(value);
    } else if (Array.isArray(value))
      value.forEach((item: unknown) => walk(item, key));
    else if (isObject(value))
      for (const [name, item] of Object.entries(value)) walk(item, name);
  };
  for (const line of network.split('\n')) {
    if (line.trim() === '') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      // A torn last line holds no body to read.
      if (error instanceof SyntaxError) continue;
      throw error;
    }
    const body =
      isObject(parsed) && isObject(parsed['event'])
        ? (parsed['event']['response'] as { body?: unknown } | undefined)?.body
        : undefined;
    if (typeof body !== 'string') continue;
    const trimmed = body.trim();
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) continue;
    try {
      walk(JSON.parse(trimmed), '');
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  return [...found];
}

/** The headers that carry a credential, by their lowercased names. */
const CREDENTIAL_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
]);

/** The secret part of one credential header's value: no scheme, no cookie name or attribute. */
function credentialParts(name: string, value: string): string[] {
  if (name === 'authorization' || name === 'proxy-authorization') {
    const space = value.indexOf(' ');
    return [space === -1 ? value.trim() : value.slice(space + 1).trim()];
  }
  // A Cookie header holds `a=1; b=2`, and the proxy joins two of them with
  // `, ` (`a=1, b=2`, recorded on kitchen.larder.example); each Set-Cookie holds
  // `a=1; Path=/`, two joined by a new line or by `, ` before the next
  // `name=` (an Expires date's own comma is followed by a day, not a name).
  const pairs =
    name === 'cookie'
      ? value.split(/[;,]/u)
      : value
          .split(/\n|,\s*(?=[^\s;,=]+=)/u)
          .map((line) => line.split(';')[0] ?? '');
  return pairs.map((pair) => {
    const equals = pair.indexOf('=');
    // A cookie's value may be quoted (RFC 6265): the record escapes the
    // quotes, so only the inside is found and masked.
    return equals === -1
      ? ''
      : pair
          .slice(equals + 1)
          .trim()
          .replace(/^"(.*)"$/u, '$1');
  });
}

/**
 * Every credential the proxy saw in a header (runtime LLD 5.1, parent's
 * ruling 2026-11-21): each Authorization, Proxy-Authorization, Cookie and
 * Set-Cookie value of a request or a response. The proxy keeps headers only
 * on the product's hosts, so these are the product's; a sign-in made inside
 * the sandbox (an MCP server's OAuth token, a CLI's device login, a new
 * session) is masked though no tool saved it. The header's name and the
 * status stay readable. A cookie is taken only from the marker's shortest
 * form up: a short one (`en`, `1`) is a locale or a flag, and would be masked
 * inside every header and every equal field. An Authorization value is taken
 * at any length.
 */
export function credentialHeaderValues(network: string): string[] {
  const found = new Set<string>();
  const take = (name: string, value: unknown) => {
    for (const one of Array.isArray(value) ? value : [value])
      if (typeof one === 'string')
        for (const part of credentialParts(name, one))
          // A cookie under the marker's shortest form (a locale, a consent
          // flag) would be masked inside every header and every equal
          // field, so it is left; an Authorization value never is such a
          // flag, and is taken at any length.
          if (
            part !== '' &&
            (!name.endsWith('cookie') ||
              Buffer.byteLength(part) >= SHORTEST_GLOBAL_BYTES)
          )
            found.add(part);
  };
  const takeAll = (headers: unknown) => {
    if (!isObject(headers)) return;
    for (const [header, value] of Object.entries(headers)) {
      const name = header.toLowerCase();
      if (CREDENTIAL_HEADERS.has(name)) take(name, value);
    }
  };
  for (const line of network.split('\n')) {
    if (line.trim() === '') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      // A torn last line holds no header to read.
      if (error instanceof SyntaxError) continue;
      throw error;
    }
    const event = isObject(parsed) ? parsed['event'] : undefined;
    if (!isObject(event)) continue;
    for (const side of [event['request'], event['response']])
      if (isObject(side)) takeAll(side['headers']);
  }
  return [...found];
}

/**
 * Every value an attempt's record must not hold, split by length (the
 * replace list, runner-recording LLD 4.9): the secrets handed in, every
 * `environment` value, every HttpOnly cookie value of a loaded browser
 * state of 14 bytes or more, what the proxy saw, what "save credential" saved, what mail
 * handed the agent, the tokens the product sent back in a response body, and
 * every credential header the proxy saw.
 */
export function recordSecrets(input: {
  readonly handedIn: readonly string[];
  readonly environment: Readonly<Record<string, string>>;
  readonly loadedCookies: readonly {
    readonly value: string;
    readonly httpOnly: boolean;
  }[];
  readonly seen: Iterable<string>;
  readonly saved: readonly string[];
  readonly mailTexts: readonly string[];
  readonly recordTexts: readonly string[];
  /** The proxy's record, `network.jsonl`, as written. */
  readonly network: string;
}): { readonly global: string[]; readonly short: string[] } {
  return byLength([
    ...input.handedIn,
    ...Object.values(input.environment),
    // From the marker's shortest form up, as a header's cookie: a short one
    // (`1`, `true`, `en`) is a flag or a locale, and would be masked in
    // every equal field and query value (`?page=1`).
    ...input.loadedCookies
      .filter(
        (cookie) =>
          cookie.httpOnly &&
          Buffer.byteLength(cookie.value) >= SHORTEST_GLOBAL_BYTES,
      )
      .map((cookie) => cookie.value),
    ...input.seen,
    ...input.saved,
    ...secretsFromMail(input.mailTexts, input.recordTexts),
    ...tokensInResponses(input.network),
    ...credentialHeaderValues(input.network),
  ]);
}

/**
 * Every closed value a JSON Schema allows (each `enum` option and `const`):
 * the values a report's masking leaves alone.
 */
export function closedValuesOf(schema: unknown): Set<string> {
  const found = new Set<string>();
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(walk);
      return;
    }
    if (!isObject(value)) return;
    const options: unknown[] = Array.isArray(value['enum'])
      ? value['enum']
      : [];
    for (const option of [...options, value['const']])
      if (typeof option === 'string') found.add(option);
    Object.values(value).forEach(walk);
  };
  walk(schema);
  return found;
}
