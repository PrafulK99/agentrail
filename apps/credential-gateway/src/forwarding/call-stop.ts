/**
 * What ends one call from outside the provider, and the waits that end with
 * it.
 *
 * A call is stopped by its client going away or its token expiring; either
 * ends a stream in flight as well as a wait. Shutdown is different: a stream
 * in flight is a turn the drain waits for, so shutdown ends only a wait --
 * holding a refused request, or waiting for the control plane to take a
 * refusal -- and the last answer is forwarded.
 */

export type CallEnd = 'client_gone' | 'token_expired';
export type WaitEnd = CallEnd | 'shutdown';

export interface CallStop {
  /** What stopped the call, once something has. */
  readonly reason: () => CallEnd | undefined;
  halt(why: CallEnd): void;
  /** Runs once the call is stopped. Returns a function that detaches it. */
  onHalt(listener: (why: CallEnd) => void): () => void;
  /** `work`, unless the call stops or the gateway shuts down first. */
  race<T>(
    work: Promise<T>,
  ): Promise<
    | { readonly done: true; readonly value: T }
    | { readonly done: false; readonly why: WaitEnd }
  >;
  /** Waits `ms`; resolves with what ended the wait early, if anything did. */
  wait(ms: number): Promise<WaitEnd | undefined>;
  dispose(): void;
}

export function createCallStop(input: {
  /** When the run token dies, and with it the call. */
  readonly expiresAt: Date;
  /** Wall clock, in milliseconds. */
  readonly now: () => number;
  /** Aborted when the gateway shuts down. */
  readonly shutdown: AbortSignal;
}): CallStop {
  let reason: CallEnd | undefined;
  let disposed = false;
  const listeners = new Set<(why: CallEnd) => void>();
  let stopped: (why: WaitEnd) => void = () => undefined;
  const ended = new Promise<WaitEnd>((resolve) => {
    stopped = resolve;
  });

  const halt = (why: CallEnd): void => {
    if (disposed || reason !== undefined) return;
    reason = why;
    stopped(why);
    for (const listener of [...listeners]) listener(why);
  };

  // Unreferenced, so that a pending timer alone never holds the process
  // open: what keeps a call alive is its sockets.
  const expiry = setTimeout(() => {
    halt('token_expired');
  }, input.expiresAt.getTime() - input.now()).unref();
  const onShutdown = (): void => {
    stopped('shutdown');
  };
  if (input.shutdown.aborted) onShutdown();
  else input.shutdown.addEventListener('abort', onShutdown, { once: true });

  const race: CallStop['race'] = async (work) =>
    Promise.race([
      work.then((value) => ({ done: true as const, value })),
      ended.then((why) => ({ done: false as const, why })),
    ]);

  return {
    reason: () => reason,
    halt,
    onHalt(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    race,
    async wait(ms) {
      let timer: NodeJS.Timeout | undefined;
      const outcome = await race(
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, ms);
        }),
      );
      clearTimeout(timer);
      return outcome.done ? undefined : outcome.why;
    },
    dispose() {
      disposed = true;
      clearTimeout(expiry);
      listeners.clear();
      input.shutdown.removeEventListener('abort', onShutdown);
    },
  };
}
