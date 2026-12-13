/**
 * A keys attempt's `done` (access LLD §5.3): the call it cites as `accepted`
 * is a line of the network record that the product answered 2xx, on one of
 * the surface's hosts, and whose request carried the key -- the one handed
 * in (`PRODUCT_KEY`) or one this attempt saved. Run by the recorder when the
 * agent reports, on the unmasked network record, after the report check
 * every kind gets (the line exists, is from the agent's own work, and is on
 * a product host). Only here can the key itself be looked for: the API sees
 * the record with the key masked.
 *
 * A keys attempt's `stopped` is the product's answer to what the agent did
 * (parent's rulings, 2026-11-20, after an JobBoard attempt stopped on its
 * docs' words): among its citations, a shell command's output; a refusal
 * (400 or above) from the surface's own hosts, or another response on a
 * product host to a request that is not a plain read; or a page the
 * signed-in app showed. Nothing under the record's documentation surfaces
 * counts, and neither do the agent's own words or its browser commands.
 *
 * Pure: the recorder hands it text. Which host and path are the product's
 * is the shared rule in @agentrail/contracts (`isProductHost`, `siteKey`), the
 * same the report check reads.
 */

import { isProductHost } from '@agentrail/contracts';
import { hostOf, siteKey } from '@agentrail/contracts/site';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function lineAt(network: string, seq: number): Record<string, unknown> | null {
  for (const text of network.split('\n')) {
    if (text.trim() === '') continue;
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch (error) {
      // A torn last line, written as the agent was stopped, cites nothing.
      if (error instanceof SyntaxError) continue;
      throw error;
    }
    if (isObject(value) && value.seq === seq) return value;
  }
  return null;
}

/** The cited exchange's status, host, path and request, as far as the line has them. */
function exchangeAt(
  network: string,
  seq: unknown,
): {
  readonly status: number | undefined;
  readonly host: string | undefined;
  readonly path: string | undefined;
  readonly request: unknown;
} {
  const line = typeof seq === 'number' ? lineAt(network, seq) : null;
  const event = line?.event;
  const request = isObject(event) ? event.request : undefined;
  const response = isObject(event) ? event.response : undefined;
  const status = isObject(response) ? response.status : undefined;
  const url = isObject(request) ? request.url : undefined;
  return {
    status: typeof status === 'number' ? status : undefined,
    host: typeof url === 'string' ? (hostOf(url) ?? undefined) : undefined,
    path:
      typeof url === 'string' && URL.canParse(url)
        ? new URL(url).pathname
        : undefined,
    request,
  };
}

/**
 * A key sent by HTTP Basic auth (`curl -u <key>:`) is in the request only
 * base64-encoded; the proxy records headers as sent. Decoded here so such a
 * call is seen to carry the key.
 */
function basicCredentials(request: unknown): string {
  const headers = isObject(request) ? request.headers : undefined;
  if (!isObject(headers)) return '';
  return Object.entries(headers)
    .filter(([name]) => name.toLowerCase() === 'authorization')
    .flatMap(([, value]) =>
      typeof value === 'string' && /^basic /i.test(value)
        ? [Buffer.from(value.slice(6).trim(), 'base64').toString('utf8')]
        : [],
    )
    .join(' ');
}

/** The content blocks of one stream line's message. */
function blocksOf(line: Record<string, unknown> | null): unknown[] {
  const event = line?.event;
  const message = isObject(event) ? event.message : undefined;
  const content = isObject(message) ? message.content : undefined;
  return Array.isArray(content) ? content : [];
}

/**
 * Whether a stream line is a command's output: the result of a shell tool
 * call (Claude Code's `Bash`), matched to its call by `tool_use_id`. The
 * agent's own words, a page it fetched and a file it read are not.
 */
function isCommandOutput(stream: string, seq: unknown): boolean {
  const line = typeof seq === 'number' ? lineAt(stream, seq) : null;
  const ids = blocksOf(line).flatMap((block) =>
    isObject(block) &&
    block.type === 'tool_result' &&
    typeof block.tool_use_id === 'string'
      ? [block.tool_use_id]
      : [],
  );
  if (ids.length === 0) return false;
  for (const text of stream.split('\n')) {
    if (!ids.some((id) => text.includes(id))) continue;
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch (error) {
      if (error instanceof SyntaxError) continue;
      throw error;
    }
    if (
      isObject(value) &&
      blocksOf(value).some(
        (block) =>
          isObject(block) &&
          block.type === 'tool_use' &&
          block.name === 'Bash' &&
          typeof block.id === 'string' &&
          ids.includes(block.id),
      )
    )
      return true;
  }
  return false;
}

/** The record a keys stop is read against, with the task's host lists. */
interface StopRecord {
  readonly stream: string;
  readonly network: string;
  readonly pages: string;
  /** The signed-in app's host, from the loaded state's page; none without one. */
  readonly signedInHost: string | undefined;
  readonly productHosts: readonly string[];
  readonly surfaceHosts: readonly string[] | undefined;
  /** The record's documentation surfaces, as entity keys. */
  readonly docsPaths: readonly string[] | undefined;
}

/**
 * Whether a URL is under one of the record's documentation surfaces, both
 * read as site keys (`siteKey`: `www.` aside, no trailing slash, the path's
 * case kept), as research keys them.
 */
function isDocs(
  url: string,
  docsPaths: readonly string[] | undefined,
): boolean {
  if (docsPaths === undefined) return false;
  const at = siteKey(url);
  if (at === null) return false;
  return docsPaths.some((docs) => {
    const prefix = siteKey(docs);
    return prefix !== null && (at === prefix || at.startsWith(`${prefix}/`));
  });
}

/**
 * A network response counts when it answered something the agent did on a
 * product host: a refusal (400 or above) only from the surface's own hosts;
 * otherwise a request that is not a plain read. A response under the
 * record's documentation never counts: a docs 404 is not a refusal.
 */
function isNetworkAnswer(seq: unknown, record: StopRecord): boolean {
  const line = typeof seq === 'number' ? lineAt(record.network, seq) : null;
  const exchange = line?.event;
  const request = isObject(exchange) ? exchange.request : undefined;
  const response = isObject(exchange) ? exchange.response : undefined;
  const url = isObject(request) ? request.url : undefined;
  const method = isObject(request) ? request.method : undefined;
  const status = isObject(response) ? response.status : undefined;
  if (
    typeof url !== 'string' ||
    !URL.canParse(url) ||
    typeof method !== 'string'
  )
    return false;
  const host = hostOf(url) ?? undefined;
  const { pathname } = new URL(url);
  if (
    !isProductHost(record.productHosts, host, pathname) ||
    isDocs(url, record.docsPaths)
  )
    return false;
  // A refusal counts only from the surface's own hosts, whatever was asked.
  if (typeof status === 'number' && status >= 400)
    return (
      record.surfaceHosts !== undefined &&
      isProductHost(record.surfaceHosts, host, pathname)
    );
  return !['GET', 'HEAD'].includes(method.toUpperCase());
}

/**
 * A page counts when the signed-in app showed it, outside the record's
 * documentation. Where research wrote no documentation surface, the app's
 * host alone decides (a known gap: docs on the app's own host then count).
 */
function isPageAnswer(seq: unknown, record: StopRecord): boolean {
  if (record.signedInHost === undefined) return false;
  const line = typeof seq === 'number' ? lineAt(record.pages, seq) : null;
  const url = line?.url;
  return (
    typeof url === 'string' &&
    URL.canParse(url) &&
    hostOf(url) === record.signedInHost &&
    !isDocs(url, record.docsPaths)
  );
}

/** Whether one cited event is the product answering what the agent did. */
function isProductAnswer(event: unknown, record: StopRecord): boolean {
  if (!isObject(event)) return false;
  switch (event.file) {
    case 'stream':
      return isCommandOutput(record.stream, event.seq);
    case 'network':
      return isNetworkAnswer(event.seq, record);
    case 'pages':
      return isPageAnswer(event.seq, record);
    default:
      // The CDP log holds the agent's own commands to the browser.
      return false;
  }
}

/** Why a keys report's `stopped` is not the product's answer, or null. */
export function keysStopProblem(
  input: StopRecord & { readonly report: unknown },
): string | null {
  const { report } = input;
  if (!isObject(report) || report.result !== 'stopped') return null;
  // A GitHub- or Google-only sign-in ends as ours, never as the product's
  // refusal, so it needs no product answer.
  if (report.stoppedReason === 'sso_only') return null;
  const steps = Array.isArray(report.steps) ? report.steps : [];
  const answered = steps.some(
    (step) => isObject(step) && isProductAnswer(step.event, input),
  );
  return answered
    ? null
    : "stopped cites no answer from the product to something you did: a page you read (its documentation, say) is not the product refusing. Cite the product's own answer to your request or command, or end not made if it offers no key for this surface";
}

/** Why a keys report's `accepted` does not show the key accepted, or null. */
export function keysAcceptedProblem(input: {
  readonly report: unknown;
  readonly network: string;
  /** The key handed in and every key this attempt saved. */
  readonly keys: readonly string[];
  readonly surfaceHosts: readonly string[] | undefined;
}): string | null {
  const { report } = input;
  if (!isObject(report) || report.result !== 'done') return null;
  const accepted = report.accepted;
  if (!isObject(accepted)) return null;
  const at = `accepted cites ${String(accepted.file)} line ${String(accepted.seq)}`;
  if (accepted.file !== 'network')
    return `${at}; the call the key was accepted on is a line of /record/network.jsonl`;
  const { status, host, path, request } = exchangeAt(
    input.network,
    accepted.seq,
  );
  if (status === undefined || status < 200 || status > 299)
    return `${at}, which the product answered ${status === undefined ? 'with nothing' : String(status)}; cite the call it accepted`;
  const hosts = input.surfaceHosts;
  if (hosts !== undefined && !isProductHost(hosts, host, path))
    return `${at}, a request to ${host ?? 'no host'}, which is not the surface (${hosts.join(', ')})`;
  const sent = `${JSON.stringify(request)} ${basicCredentials(request)}`;
  if (!input.keys.some((key) => key !== '' && sent.includes(key)))
    return `${at}, whose request did not carry the key`;
  return null;
}

/** A key's lifetime that counts as a sign-in token, not a lasting key. */
const SHORT_LIVED_SECONDS = 3600;

/** A JWT's lifetime in seconds, from its own exp and iat, if it is one. */
function jwtLifetime(key: string): number | undefined {
  const parts = key.split('.');
  if (parts.length !== 3 || parts[1] === undefined) return undefined;
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch (error) {
    // Three dotted parts that are not a JWT's: no lifetime to read.
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
  // Without iat the token does not say when it was issued: no answer.
  if (
    !isObject(payload) ||
    typeof payload.exp !== 'number' ||
    typeof payload.iat !== 'number'
  )
    return undefined;
  return payload.exp - payload.iat;
}

/** An expires_in the product sent beside the key, in a kept response body. */
function answeredLifetime(network: string, key: string): number | undefined {
  for (const text of network.split('\n')) {
    if (!text.includes(key)) continue;
    let line: unknown;
    try {
      line = JSON.parse(text);
    } catch (error) {
      if (error instanceof SyntaxError) continue;
      throw error;
    }
    const event = isObject(line) ? line.event : undefined;
    const response = isObject(event) ? event.response : undefined;
    const body = isObject(response) ? response.body : undefined;
    if (typeof body !== 'string' || !body.includes(key)) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch (error) {
      if (error instanceof SyntaxError) continue;
      throw error;
    }
    if (!isObject(parsed)) continue;
    const seconds = parsed.expires_in ?? parsed.expiresIn;
    if (typeof seconds === 'number') return seconds;
  }
  return undefined;
}

/**
 * Why a keys `done` rests on a key that expires within the hour, or null.
 * The lifetime is the product's own answer: the key's own exp when it is a
 * JWT, or an expires_in sent beside it in a kept response. A credential that
 * lasts minutes is a sign-in token, not a key (parent's decision,
 * 2026-11-21: Agentrail's agent sign-up handed a 300-second token).
 */
export function keysLifetimeProblem(input: {
  readonly report: unknown;
  readonly network: string;
  /** The keys the attempt was handed (its environment). */
  readonly handed: readonly string[];
  /** Every key this attempt saved. */
  readonly saved: readonly string[];
}): string | null {
  const { report } = input;
  if (!isObject(report) || report.result !== 'done') return null;
  // A key made rests on what this attempt saved: a stale handed key it
  // replaced is not judged. A key still valid rests on the handed one too.
  const keys =
    report.mode === 'key_made'
      ? input.saved
      : [...input.handed, ...input.saved];
  for (const key of keys) {
    if (key === '') continue;
    const seconds = jwtLifetime(key) ?? answeredLifetime(input.network, key);
    if (seconds !== undefined && seconds < SHORT_LIVED_SECONDS)
      return `the key expires ${String(Math.round(seconds / 60))} minutes after it was issued, by the product's own answer: it is a sign-in token, not a lasting key. If the product offers no lasting key for this surface, report result not_made with reason short_lived_token`;
  }
  return null;
}
