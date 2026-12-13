import type { IncomingHttpHeaders } from 'node:http';
import {
  brotliDecompressSync,
  gunzipSync,
  inflateSync,
  zstdDecompressSync,
} from 'node:zlib';

import {
  accountRefusal,
  isDailyQuota,
  PAYMENT_REQUIRED,
  reasonNamedIn,
  type RefusalReason,
} from '@agentrail/simulation-tokens/provider-refusal';

export type { RefusalReason };

/**
 * PURE: a provider's answer -> whether it refused the call for a reason this
 * gateway can wait out (a rate limit, an overload) or one only we can fix (no
 * credit, no quota).
 *
 * The rules are each provider's own documentation of its errors:
 *
 * - Anthropic (and DeepSeek's Anthropic-compatible API): 429
 *   `rate_limit_error` with `retry-after` and the `anthropic-ratelimit-*-reset`
 *   times; 529 `overloaded_error`; 402 `billing_error`; a 429 whose
 *   `error.details.error_code` is `enforced_spend_limit_reached`; and a 400
 *   whose message says the credit balance is too low or the usage limit is
 *   reached (measured 2026-11-13: `invalid_request_error`, "Your credit
 *   balance is too low to access the Anthropic API..."). DeepSeek: 429, 503
 *   "server overloaded", 402 "insufficient balance".
 * - Azure OpenAI's v1 API: 429 with `retry-after-ms` and `retry-after`; the
 *   codes `insufficient_quota` and `credit_balance_exhausted` are a quota.
 * - Google's Gemini API: 429 `RESOURCE_EXHAUSTED`, with a `RetryInfo`
 *   `retryDelay` among its details when it says when to try again; a
 *   violation of a per-day quota (`QuotaFailure`, a `quotaId` naming
 *   `PerDay`) is a quota no wait inside a run clears; 503 `UNAVAILABLE`.
 * - Meta: 429 and 503 with `Retry-After`; 402.
 * - xAI and Cursor: 429, with `Retry-After` when they send one.
 *
 * Anything else is no refusal of this kind and is forwarded as it came.
 * Which refusals are the account's own (no credit, no quota) is the one rule
 * the API's model adapters share: `@agentrail/simulation-tokens/provider-refusal`.
 */

export type Refusal =
  | {
      readonly kind: 'wait';
      readonly reason: 'rate_limit' | 'overload';
      /** How long the provider said to wait, when it said. */
      readonly waitMs: number | undefined;
    }
  | { readonly kind: 'final'; readonly reason: 'credit' | 'quota' };

/**
 * How long one request is held, waiting out a provider's refusals, before
 * the last refusal is forwarded. Below the shortest deadline an agent puts on
 * a request: Claude Code 600 s per attempt (`API_TIMEOUT_MS`), OpenCode 300 s
 * (`headerTimeout`), Pi 300 s (`httpIdleTimeoutMs`), Codex 300 s
 * (`stream_idle_timeout_ms`). Held past the shortest, the agent abandons the
 * request mid-wait; held less, the agent's own retry sends a new request,
 * which is held the same way.
 */
export const REFUSAL_HOLD_MS = 240_000;

/**
 * With no time from the provider, the wait starts at a second and doubles up
 * to a minute, each with jitter so that runs refused together do not all ask
 * again together: what every one of these providers recommends.
 */
const FIRST_BACKOFF_MS = 1_000;
const LONGEST_BACKOFF_MS = 60_000;

/**
 * Largest provider retry hint accepted as a real wait (24 hours). Anything
 * larger -- such as an epoch timestamp mistaken for a delta or an overflowed
 * value like `1e16` -- is ignored so normal backoff applies instead of
 * stranding a run or overflowing `Date` when formatting `retryAt`.
 */
const MAX_HINTED_WAIT_MS = 24 * 60 * 60 * 1_000;

const WAIT_STATUSES: Readonly<
  Record<string, Readonly<Record<number, 'rate_limit' | 'overload'>>>
> = {
  anthropic: { 429: 'rate_limit', 529: 'overload' },
  deepseek: { 429: 'rate_limit', 503: 'overload' },
  openai: { 429: 'rate_limit' },
  google: { 429: 'rate_limit', 503: 'overload' },
  meta: { 429: 'rate_limit', 503: 'overload' },
  xai: { 429: 'rate_limit' },
  cursor: { 429: 'rate_limit' },
};

/**
 * Whether an answer with this status could be a refusal, so that its body is
 * read whole before any of it is forwarded. Every other answer streams.
 */
export function mayBeRefusal(provider: string, status: number): boolean {
  return (
    WAIT_STATUSES[provider]?.[status] !== undefined ||
    (status === 402 && PAYMENT_REQUIRED.has(provider)) ||
    (status === 400 && provider === 'anthropic')
  );
}

export function classifyRefusal(input: {
  readonly provider: string;
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  /** The answer's body, as it came: still in its `content-encoding`. */
  readonly body: Buffer;
  /** Wall clock, in milliseconds. */
  readonly now: number;
}): Refusal | undefined {
  const { provider, status } = input;
  if (!mayBeRefusal(provider, status)) return undefined;
  const error = errorOf(
    readBody(input.body, input.headers['content-encoding']),
  );

  const final = accountRefusal({ provider, status, error });
  if (final !== undefined) return { kind: 'final', reason: final };
  const reason = WAIT_STATUSES[provider]?.[status];
  if (reason === undefined) return undefined;
  return {
    kind: 'wait',
    reason,
    waitMs: hintedWait(input.headers, error, input.now),
  };
}

/**
 * A refusal inside an answer that had already begun -- an error event in a
 * stream, an error message on a WebSocket: Anthropic's `error` event, the
 * Responses API's `response.failed` and `error` (Codex's WebSocket sends a
 * standalone one), a Gemini chunk that is an error. Such a refusal is never
 * waited out: the agent has its answer's beginning already.
 */
export function refusalInEvent(event: unknown):
  | {
      readonly reason: RefusalReason;
      readonly status?: number;
      readonly waitMs?: number;
    }
  | undefined {
  if (!isRecord(event)) return undefined;
  const type = event.type;
  // Gemini's error chunk has no type of its own: it is `{ error: {...} }`.
  if (type === undefined && isRecord(event.error)) {
    return refusalInGeminiError(event.error);
  }
  if (type === 'response.failed') {
    const response = isRecord(event.response) ? event.response : {};
    const named = reasonNamedIn(response.error);
    return named === undefined ? undefined : { reason: named };
  }
  if (type === 'error') {
    const named = reasonNamedIn(event.error) ?? reasonNamedIn(event);
    const status =
      typeof event.status === 'number'
        ? event.status
        : typeof event.status_code === 'number'
          ? event.status_code
          : undefined;
    return named === undefined ? undefined : withStatus(named, status);
  }
  return undefined;
}

/**
 * How long to wait before asking again: the provider's own time when it gave
 * one, else the backoff for this many waits so far. `random` is in [0, 1).
 */
export function waitBeforeAsking(
  refusal: Extract<Refusal, { kind: 'wait' }>,
  waitsSoFar: number,
  random: () => number,
): number {
  if (refusal.waitMs !== undefined) return refusal.waitMs;
  const ceiling = Math.min(
    LONGEST_BACKOFF_MS,
    FIRST_BACKOFF_MS * 2 ** waitsSoFar,
  );
  return ceiling / 2 + random() * (ceiling / 2);
}

function refusalInGeminiError(error: Record<string, unknown>):
  | {
      readonly reason: RefusalReason;
      readonly status?: number;
      readonly waitMs?: number;
    }
  | undefined {
  const code = typeof error.code === 'number' ? error.code : undefined;
  const named = reasonNamedIn(error);
  const waitMs = geminiRetryDelay(error);
  if (named !== undefined) {
    return withStatus(
      named,
      code,
      named === 'rate_limit' || named === 'overload' ? waitMs : undefined,
    );
  }
  if (code === 429) {
    if (isDailyQuota(error)) return withStatus('quota', code);
    return withStatus('rate_limit', code, waitMs);
  }
  if (code === 503) return withStatus('overload', code, waitMs);
  return undefined;
}

function withStatus(
  reason: RefusalReason,
  status: number | undefined,
  waitMs?: number,
): {
  readonly reason: RefusalReason;
  readonly status?: number;
  readonly waitMs?: number;
} {
  return {
    reason,
    ...(status === undefined ? {} : { status }),
    ...(waitMs === undefined ? {} : { waitMs }),
  };
}

const DECOMPRESS: Readonly<Record<string, (body: Buffer) => Buffer>> = {
  gzip: gunzipSync,
  deflate: inflateSync,
  br: brotliDecompressSync,
  zstd: zstdDecompressSync,
};

/**
 * The body as JSON, or nothing when it is not readable as JSON. A refusal is
 * still a refusal by its status: an unreadable body only means it names
 * nothing more, and the body is forwarded as it came either way.
 */
function readBody(body: Buffer, encoding: string | undefined): unknown {
  if (body.length === 0) return undefined;
  const decompress =
    encoding === undefined || encoding === 'identity'
      ? (raw: Buffer) => raw
      : DECOMPRESS[encoding];
  if (decompress === undefined) return undefined;
  try {
    return JSON.parse(decompress(body).toString('utf8')) as unknown;
  } catch (error: unknown) {
    // Not JSON, or not the encoding it said: zlib's errors carry an errno.
    if (error instanceof SyntaxError) return undefined;
    if (error instanceof Error && 'errno' in error) return undefined;
    throw error;
  }
}

/** Every provider here puts its error under `error`. */
function errorOf(body: unknown): Record<string, unknown> {
  return isRecord(body) && isRecord(body.error) ? body.error : {};
}

/**
 * A provider's retry wait from HTTP response headers: `retry-after-ms` (Azure),
 * `retry-after` in seconds or as a date, or Anthropic's earliest
 * `anthropic-ratelimit-*-reset`. Zero, past, or out-of-range values are
 * ignored so normal backoff applies instead.
 */
export function headerRetryWaitMs(
  headers: IncomingHttpHeaders,
  now: number,
): number | undefined {
  if (headers['retry-after-ms'] !== undefined) {
    const valid = validHintedWait(Number(headers['retry-after-ms']), now);
    if (valid !== undefined) return valid;
  }
  const retryAfter = headers['retry-after'];
  if (retryAfter !== undefined) {
    if (retryAfter.trim() !== '') {
      const valid = validHintedWait(Number(retryAfter) * 1000, now);
      if (valid !== undefined) return valid;
    }
    const at = Date.parse(retryAfter);
    if (!Number.isNaN(at)) {
      const valid = validHintedWait(at - now, now);
      if (valid !== undefined) return valid;
    }
  }
  return anthropicResetWait(headers, now);
}

/**
 * The provider's own time to wait: response headers (`retry-after-ms`,
 * `retry-after`, Anthropic's earliest `anthropic-ratelimit-*-reset`), or
 * Gemini's `RetryInfo.retryDelay`. A time of zero, one already past, or one
 * outside representable bounds is no time at all: asking again at once would
 * be refused again at once, and an absurd hint would overflow `Date`, so the
 * backoff applies instead.
 */
function hintedWait(
  headers: IncomingHttpHeaders,
  error: Record<string, unknown>,
  now: number,
): number | undefined {
  return headerRetryWaitMs(headers, now) ?? geminiRetryDelay(error, now);
}

function validHintedWait(waitMs: number, now?: number): number | undefined {
  if (!Number.isFinite(waitMs) || waitMs <= 0 || waitMs > MAX_HINTED_WAIT_MS) {
    return undefined;
  }
  if (
    now !== undefined &&
    !Number.isFinite(new Date(now + Math.ceil(waitMs)).getTime())
  ) {
    return undefined;
  }
  return waitMs;
}

/** Until Anthropic's earliest `anthropic-ratelimit-*-reset`, when it is ahead. */
function anthropicResetWait(
  headers: IncomingHttpHeaders,
  now: number,
): number | undefined {
  const resets = Object.entries(headers)
    .filter(
      ([name]) =>
        name.startsWith('anthropic-ratelimit-') && name.endsWith('-reset'),
    )
    .map(([, value]) => Date.parse(String(value)))
    .filter((at) => !Number.isNaN(at));
  if (resets.length === 0) return undefined;
  return validHintedWait(Math.min(...resets) - now, now);
}

/** Gemini's `RetryInfo.retryDelay`, such as `"39s"`, when it is valid and positive. */
function geminiRetryDelay(
  error: Record<string, unknown>,
  now?: number,
): number | undefined {
  const details = Array.isArray(error.details) ? error.details : [];
  for (const detail of details) {
    const delay = isRecord(detail) ? detail.retryDelay : undefined;
    const seconds =
      typeof delay === 'string'
        ? /^(\d+(?:\.\d+)?)s$/.exec(delay)?.[1]
        : undefined;
    if (seconds !== undefined) {
      const valid = validHintedWait(Number(seconds) * 1000, now);
      if (valid !== undefined) return valid;
    }
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Whether an event's text might be a refusal, so that the many that cannot
 * are not parsed for one.
 */
export function mayCarryRefusal(text: string): boolean {
  return /"type"\s*:\s*"error"|"response\.failed"|"error"\s*:\s*\{/.test(text);
}
