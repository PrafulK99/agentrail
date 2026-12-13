import { Transform } from 'node:stream';

const MARKER_OPEN = '[argus-secret';
const MARKER_CLOSE = ']';
const MARKER_SHORTEST = MARKER_OPEN.length + MARKER_CLOSE.length;

/**
 * The shortest value replaced wherever it appears (the marker's own
 * shortest form). A shorter one would rewrite unrelated text in every file
 * (`null` in every JSON null, `api` in `api.mailer.example`), so callers mask it
 * only in place, or not at all (decided 2026-11-20 for brand discovery's
 * attempts, and taken for a run's saved sign-in state).
 */
export const SHORTEST_GLOBAL_BYTES = MARKER_SHORTEST;

/**
 * Values split by `SHORTEST_GLOBAL_BYTES`: those safe to replace everywhere,
 * and the shorter ones. An empty value is neither: it is never a secret.
 */
export function byLength(values: Iterable<string>): {
  readonly global: string[];
  readonly short: string[];
} {
  const global = new Set<string>();
  const short = new Set<string>();
  for (const value of values) {
    if (value === '') continue;
    if (Buffer.byteLength(value) >= SHORTEST_GLOBAL_BYTES) global.add(value);
    else short.add(value);
  }
  return { global: [...global], short: [...short] };
}

/**
 * What stands where a secret was: `[argus-secret---…]` for a value of 14
 * bytes or more, `#` repeated for a shorter one, always the value's own byte
 * length.
 */
function markerFor(byteLength: number): Buffer {
  return Buffer.from(
    byteLength >= MARKER_SHORTEST
      ? `${MARKER_OPEN}${'-'.repeat(byteLength - MARKER_SHORTEST)}${MARKER_CLOSE}`
      : '#'.repeat(byteLength),
  );
}

interface Secret {
  readonly value: Buffer;
  readonly marker: Buffer;
}

/**
 * The forms a value takes once a writer has escaped it: inside a JSON string
 * (an agent's JSON output, network.jsonl), inside a JSON string held in
 * another (a product's JSON response stored as network.jsonl's `body`), in a
 * URL, and in a form body. A
 * key or password holding a quote, a backslash or an `&` is stored in these
 * forms, which hold no plain copy of it.
 *
 * JSON lets a writer escape `/` as `\/`, and PHP's `json_encode` and
 * Symfony's `JsonResponse` do by default, so a base64 key holding a `/`
 * comes back from such a server as `ab\/cd`: that form, and the same held
 * in another JSON string, are matched too.
 */
function escapedForms(value: string): string[] {
  const json = JSON.stringify(value).slice(1, -1);
  const slashEscaped = json.replaceAll('/', '\\/');
  return [
    value,
    json,
    JSON.stringify(json).slice(1, -1),
    slashEscaped,
    JSON.stringify(slashEscaped).slice(1, -1),
    encodeURIComponent(value),
    new URLSearchParams({ v: value }).toString().slice('v='.length),
  ];
}

/** Each value's escaped forms, each with the marker that stands in its place. */
function secretsOf(values: readonly string[]): Secret[] {
  return [...new Set(values.flatMap(escapedForms))]
    .map((value) => Buffer.from(value))
    .filter((value) => value.length > 0)
    .map((value) => ({ value, marker: markerFor(value.length) }));
}

/**
 * Replaces, in place, every match of `secrets` starting at or after `from`
 * and before `decided`; returns where the last replaced match ends. At each
 * position the longest value wins, so a value that starts with another is
 * replaced whole.
 */
function replaceIn(
  bytes: Buffer,
  secrets: readonly Secret[],
  decided: number,
  from: number,
): number {
  const matches: { at: number; secret: Secret }[] = [];
  for (const secret of secrets) {
    for (
      let at = bytes.indexOf(secret.value);
      at !== -1 && at < decided;
      at = bytes.indexOf(secret.value, at + 1)
    ) {
      matches.push({ at, secret });
    }
  }
  matches.sort(
    (a, b) => a.at - b.at || b.secret.value.length - a.secret.value.length,
  );
  let end = from;
  for (const { at, secret } of matches) {
    if (at < end) continue;
    secret.marker.copy(bytes, at);
    end = at + secret.value.length;
  }
  return end;
}

/**
 * `bytes` with each of `values`, and each of its escaped forms, replaced by a
 * marker of the same byte length, as `markSecrets` does to a stream: for a
 * piece already whole, such as one line of the live log.
 */
export function markedIn(bytes: Buffer, values: readonly string[]): Buffer {
  const copy = Buffer.from(bytes);
  replaceIn(copy, secretsOf(values), copy.length, 0);
  return copy;
}

/**
 * A stream transform that replaces each of `values`, and each of its escaped
 * forms, with a marker of the same byte length (runtime LLD 9.3). Byte offsets never move, so a tar's
 * headers and a SQLite file stay valid.
 *
 * A match is decided only where the longest value starting there would fit
 * in the bytes seen so far, so the last `longest value − 1` bytes of each
 * chunk are held back, unchanged, until the next. At each position the
 * longest value wins, so a value that starts with another is replaced whole.
 */
export function markSecrets(values: readonly string[]): Transform {
  const secrets = secretsOf(values);
  const holdBack = Math.max(0, ...secrets.map(({ value }) => value.length - 1));
  let held = Buffer.alloc(0);
  // Bytes at the start of `held` already inside a replaced match.
  let covered = 0;

  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      const bytes = Buffer.concat([held, chunk]);
      const ready = Math.max(0, bytes.length - holdBack);
      const end = replaceIn(bytes, secrets, ready, covered);
      held = bytes.subarray(ready);
      covered = Math.max(0, end - ready);
      done(null, bytes.subarray(0, ready));
    },
    flush(done) {
      // The stream has ended: whatever matches the held bytes hold is whole.
      replaceIn(held, secrets, held.length, covered);
      done(null, held);
    },
  });
}
