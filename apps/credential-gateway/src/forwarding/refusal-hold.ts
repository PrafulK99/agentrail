import type { IncomingHttpHeaders } from 'node:http';

import type { CallStop, WaitEnd } from './call-stop.js';
import {
  classifyRefusal,
  waitBeforeAsking,
  type Refusal,
  type RefusalReason,
} from './provider-refusal.js';

/**
 * A request held while its provider refuses it for a reason that passes --
 * a rate limit, an overload -- and asked again in place, so the agent sees
 * only the answer that came after.
 *
 * **When it is asked again.** Only when the provider's whole answer has been
 * read, is a refusal of that kind, and not one byte of it has gone to the
 * client. A refused request generated nothing, so asking again cannot repeat
 * billed output. Never after a network error or a reset (the provider may
 * have started work), never once an answer has begun, never for an error
 * inside a stream: those reach the agent as they came.
 *
 * **How long.** The provider's own time, or a backoff, between tries; no
 * count of tries. One request is held for at most `holdMs` in all, then the
 * last refusal is forwarded untouched -- at once when the provider's wait, or
 * the next backoff, would not end inside the hold, since asking at the bound
 * would only be refused again. The wait also ends when the client
 * goes (nothing is forwarded or asked again), the token expires, or the
 * gateway shuts down (the last refusal is forwarded).
 *
 * **What is recorded first.** Every refusal read as an answer -- each one
 * held, the last one forwarded, and one that is final (no credit, no quota)
 * -- is sent to the control plane and taken before the wait begins or the
 * refusal is forwarded, so the latest refusal is on record before the agent
 * can act on it. The control plane keeps the latest, and a completed answer
 * from another call clears only refusals before it, so one reported once
 * would leave a held call's later refusals off the record. That wait is part
 * of the hold too: one not taken before the call stops, or before `holdMs`
 * has passed since the call's first refusal, is forwarded all the same, and
 * the call says so.
 */

/** A provider's answer read whole, nothing of it forwarded yet. */
export interface ReadAnswer {
  readonly status: number;
  readonly statusMessage: string;
  readonly headers: IncomingHttpHeaders;
  /** The headers as they came, names and order kept, for a raw socket. */
  readonly rawHeaders: readonly string[];
  readonly body: Buffer;
  /** When it arrived, in milliseconds. */
  readonly at: number;
}

/** A refusal seen on a call, for the control plane. */
export interface ObservedRefusal {
  readonly status: number;
  readonly reason: RefusalReason;
  readonly at: Date;
  /** Earliest time to try again, for a passing refusal (`rate_limit`, `overload`). */
  readonly retryAt?: Date;
  /** Read from inside an answer that had begun, rather than as the answer. */
  readonly inStream: boolean;
}

/**
 * Turns a refusal read inside a stream into an `ObservedRefusal` carrying a
 * `retryAt` for passing refusals (`rate_limit`, `overload`), using the later
 * applicable deadline from the event's own retry hint and the response
 * headers' retry deadline (measured at header receipt), falling back to the
 * gateway's backoff when neither applies. Final refusals (`credit`, `quota`)
 * carry no `retryAt`.
 */
export function streamObservedRefusal(input: {
  readonly refusal: {
    readonly reason: RefusalReason;
    readonly status?: number;
    readonly waitMs?: number;
  };
  readonly fallbackStatus: number;
  readonly at: number;
  /** Retry deadline from the response headers, measured at header receipt (epoch ms). */
  readonly headerRetryAt?: number | undefined;
  readonly random: () => number;
}): ObservedRefusal {
  const { reason, status, waitMs } = input.refusal;
  let retryAt: Date | undefined;
  if (reason === 'rate_limit' || reason === 'overload') {
    const headerWaitMs =
      input.headerRetryAt !== undefined && input.headerRetryAt > input.at
        ? input.headerRetryAt - input.at
        : undefined;
    const effectiveWaitMs =
      waitMs !== undefined && headerWaitMs !== undefined
        ? Math.max(waitMs, headerWaitMs)
        : (waitMs ?? headerWaitMs);
    retryAt = new Date(
      input.at +
        Math.ceil(
          waitBeforeAsking(
            { kind: 'wait', reason, waitMs: effectiveWaitMs },
            0,
            input.random,
          ),
        ),
    );
  }
  return {
    status: status ?? input.fallbackStatus,
    reason,
    at: new Date(input.at),
    ...(retryAt === undefined ? {} : { retryAt }),
    inStream: true,
  };
}

export type AttemptOutcome<T> =
  /** The answer was read whole; nothing of it is forwarded yet. */
  | { readonly kind: 'read'; readonly answer: ReadAnswer }
  /** The provider never answered: a network error, a reset, no headers. */
  | { readonly kind: 'unanswered'; readonly error: unknown }
  /** The answer is the caller's: forwarded as it streamed. */
  | { readonly kind: 'done'; readonly value: T };

export type HeldOutcome<T> = {
  readonly attempts: number;
  /** How long was spent waiting between tries, in milliseconds. */
  readonly waitedMs: number;
} & (
  | Extract<AttemptOutcome<T>, { kind: 'done' | 'unanswered' }>
  | {
      readonly kind: 'answer';
      /** To forward, unless the client has gone. */
      readonly answer: ReadAnswer;
      readonly refusal?: Refusal;
      /** What ended a wait before the provider stopped refusing. */
      readonly ended?: WaitEnd;
      /** The refusal was not taken by the control plane before this. */
      readonly unacknowledged: boolean;
    }
);

export async function holdThroughRefusals<T>(input: {
  readonly provider: string;
  readonly stop: CallStop;
  readonly holdMs: number;
  /** Wall clock, in milliseconds. */
  readonly now: () => number;
  /** In [0, 1): the backoff's jitter. */
  readonly random: () => number;
  /** Sends the refusal; resolves once the control plane has answered. */
  readonly onRefusal: (refusal: ObservedRefusal) => Promise<void>;
  /** Asks the provider once. */
  readonly attempt: (attempt: number) => Promise<AttemptOutcome<T>>;
  /** Resolves when everything needed to ask again is at hand. */
  readonly readyToAskAgain: () => Promise<void>;
}): Promise<HeldOutcome<T>> {
  const { stop } = input;
  let attempts = 0;
  let waitedMs = 0;
  let heldSince: number | undefined;
  let last: { answer: ReadAnswer; refusal: Refusal } | undefined;

  const answer = (
    read: ReadAnswer,
    refusal: Refusal | undefined,
    ended: WaitEnd | undefined,
    unacknowledged = false,
  ): HeldOutcome<T> => ({
    kind: 'answer',
    attempts,
    waitedMs,
    answer: read,
    ...(refusal === undefined ? {} : { refusal }),
    ...(ended === undefined ? {} : { ended }),
    unacknowledged,
  });

  const unanswered = (error: unknown): HeldOutcome<T> => {
    // A try that the call's own end cut short: the last refusal is the
    // answer the client is owed, not a network error of our making.
    const why = stop.reason();
    return last !== undefined && why !== undefined
      ? answer(last.answer, last.refusal, why)
      : { kind: 'unanswered', error, attempts, waitedMs };
  };

  /**
   * The refusal sent, waited on for at most `ms`: `taken` once the control
   * plane has it, `untaken` when the time ran out first, or what stopped the
   * call. Its sending goes on after either, until the control plane has it.
   */
  const record = async (
    observed: ObservedRefusal,
    ms: number,
  ): Promise<
    | { readonly kind: 'taken' }
    | { readonly kind: 'untaken' }
    | { readonly kind: 'stopped'; readonly why: WaitEnd }
  > => {
    let timer: NodeJS.Timeout | undefined;
    const outcome = await stop.race(
      Promise.race([
        input.onRefusal(observed).then(() => true),
        new Promise<false>((resolve) => {
          timer = setTimeout(() => {
            resolve(false);
          }, ms);
        }),
      ]),
    );
    clearTimeout(timer);
    if (!outcome.done) return { kind: 'stopped', why: outcome.why };
    return outcome.value ? { kind: 'taken' } : { kind: 'untaken' };
  };

  for (;;) {
    if (last !== undefined) {
      const ready = await stop.race(input.readyToAskAgain());
      if (!ready.done) return answer(last.answer, last.refusal, ready.why);
    }
    attempts += 1;
    const outcome = await input.attempt(attempts);
    if (outcome.kind === 'done') return { ...outcome, attempts, waitedMs };
    if (outcome.kind === 'unanswered') return unanswered(outcome.error);

    const read = outcome.answer;
    const refusal = classifyRefusal({
      provider: input.provider,
      status: read.status,
      headers: read.headers,
      body: read.body,
      now: read.at,
    });
    if (refusal === undefined) return answer(read, undefined, undefined);
    last = { answer: read, refusal };
    const wait =
      refusal.kind === 'wait'
        ? waitBeforeAsking(refusal, attempts - 1, input.random)
        : undefined;
    const observed: ObservedRefusal = {
      status: read.status,
      reason: refusal.reason,
      at: new Date(read.at),
      ...(wait === undefined
        ? {}
        : { retryAt: new Date(read.at + Math.ceil(wait)) }),
      inStream: false,
    };

    heldSince ??= read.at;
    const taken = await record(
      observed,
      heldSince + input.holdMs - input.now(),
    );
    if (taken.kind === 'stopped') {
      return answer(read, refusal, taken.why, true);
    }
    if (taken.kind === 'untaken') {
      return answer(read, refusal, undefined, true);
    }
    if (wait === undefined) return answer(read, refusal, undefined);

    const left = heldSince + input.holdMs - input.now();
    if (wait >= left) return answer(read, refusal, undefined);
    const waitFrom = input.now();
    const ended = await stop.wait(wait);
    waitedMs += input.now() - waitFrom;
    if (ended !== undefined) return answer(read, refusal, ended);
  }
}

/**
 * What a call's record says about an answer read whole: what ended its wait,
 * and whether it was a refusal, final or not, and on record in time.
 */
export function answerRecord(
  held: Extract<HeldOutcome<unknown>, { kind: 'answer' }>,
  ended: WaitEnd | undefined,
): {
  readonly ended?: WaitEnd;
  readonly refusal?: {
    readonly reason: RefusalReason;
    readonly final: boolean;
  };
  readonly refusalUnacknowledged?: true;
} {
  return {
    ...(ended === undefined ? {} : { ended }),
    ...(held.refusal === undefined
      ? {}
      : {
          refusal: {
            reason: held.refusal.reason,
            final: held.refusal.kind === 'final',
          },
        }),
    ...(held.unacknowledged ? { refusalUnacknowledged: true } : {}),
  };
}
