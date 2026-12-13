import { setTimeout as sleep } from 'node:timers/promises';

/**
 * A provider's rate limit waited out and the call asked again, as the
 * credential gateway waits out every simulation provider's
 * (`agentrail/apps/credential-gateway/src/forwarding/refusal-hold.ts`), for the
 * persona's calls: Gemma's through Workers AI and Claude Haiku's choices.
 * A rate limit generated nothing, so asking again repeats no work.
 */

/** With no wait from the provider: the credential gateway's backoff. */
const FIRST_BACKOFF_MS = 1_000;
const LONGEST_BACKOFF_MS = 60_000;

/** One try: its answer, or a rate limit worth waiting out. */
export type RateLimitedTry<T, R> =
  | { readonly kind: 'answered'; readonly answer: T }
  | {
      readonly kind: 'rate_limited';
      readonly refusal: R;
      /** The provider's own wait, when it named one ahead of now. */
      readonly retryAfterMs: number | undefined;
    };

export interface RateLimitWaitBounds<R> {
  /**
   * When the request that asked must have its answer (epoch ms): no wait is
   * begun that would not end before it.
   */
  readonly answerBy: number;
  /** Told of each refusal before it is waited out. */
  readonly onRefusal: (refusal: R) => void;
  /** The request that asked; when it ends, the last refusal is the answer. */
  readonly signal?: AbortSignal;
}

/**
 * Tries until one answers. Between tries: the provider's `retryAfterMs` when
 * it gave one, else 1 s doubling to 60 s, each with jitter so calls refused
 * together do not all ask again together; no count of tries. Each refusal is
 * told to `onRefusal` before its wait, as the gateway records each before it
 * waits. The last refusal is thrown at once when the next wait would not end
 * before `answerBy`, or when `signal` ends. A try begun just before
 * `answerBy` can still be cut by the caller's own deadline. What a try
 * throws is not waited out: it is thrown as it came.
 */
export async function waitOutRateLimits<T, R extends Error>(
  tryOnce: () => Promise<RateLimitedTry<T, R>>,
  bounds: RateLimitWaitBounds<R>,
): Promise<T> {
  const { answerBy, onRefusal, signal } = bounds;
  for (let waits = 0; ; waits += 1) {
    // eslint-disable-next-line no-await-in-loop -- each try follows the last refusal
    const tried = await tryOnce();
    if (tried.kind === 'answered') return tried.answer;
    const now = Date.now();
    const wait = tried.retryAfterMs ?? backoffMs(waits);
    if (now + wait >= answerBy) throw tried.refusal;
    onRefusal(tried.refusal);
    try {
      // eslint-disable-next-line no-await-in-loop -- the wait before the next try
      await sleep(wait, undefined, signal === undefined ? {} : { signal });
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError')
        throw tried.refusal;
      throw error;
    }
  }
}

function backoffMs(waitsSoFar: number): number {
  const ceiling = Math.min(
    LONGEST_BACKOFF_MS,
    FIRST_BACKOFF_MS * 2 ** waitsSoFar,
  );
  return ceiling / 2 + Math.random() * (ceiling / 2);
}

/** `retry-after`, in seconds or as a date, when it is ahead of `now`. */
export function retryAfterMs(
  headers: Headers,
  now: number,
): number | undefined {
  const value = headers.get('retry-after');
  if (value === null || value.trim() === '') return undefined;
  const seconds = Number(value);
  if (seconds > 0) return seconds * 1000;
  const at = Date.parse(value);
  return !Number.isNaN(at) && at > now ? at - now : undefined;
}
