import type { AgentSignal } from './agent-adapter.ts';

/**
 * A first-in, first-out queue read as an async iterable.
 *
 * An adapter reads the agent as fast as the agent writes -- an approval must
 * be answered while the driver is still waiting on the persona -- and the
 * driver reads the adapter's signals at its own pace. The queue sits between
 * the two, so neither waits on the other and no line is lost or reordered.
 */
export class SignalQueue<T> {
  private readonly items: T[] = [];
  private wake: (() => void) | undefined;
  private closed = false;

  push(item: T): void {
    this.items.push(item);
    this.wake?.();
  }

  /** Nothing more will be pushed; the reader ends once it has the rest. */
  close(): void {
    this.closed = true;
    this.wake?.();
  }

  async *[Symbol.asyncIterator](): AsyncIterator<T> {
    for (;;) {
      const item = this.items.shift();
      if (item !== undefined) {
        yield item;
        continue;
      }
      if (this.closed) return;
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
      this.wake = undefined;
    }
  }
}

/**
 * An adapter's signals: whatever its sources push, in the order they push it,
 * ending once every source it `run`s has ended. A source that fails ends the
 * signals at once with its error, so a fault in an adapter reaches the driver
 * rather than vanishing with the promise that carried it -- also while
 * another source is still going: OpenCode's stdout is read for as long as
 * its server lives, and a session that could not be set up would otherwise
 * leave the run waiting until its budget ran out.
 */
export class AgentSignals {
  private readonly queue = new SignalQueue<AgentSignal>();
  private running = 0;
  private failure: { readonly error: unknown } | undefined;

  push(signal: AgentSignal): void {
    this.queue.push(signal);
  }

  run(source: () => Promise<void>): void {
    this.running += 1;
    source().then(
      () => {
        this.finish();
      },
      (error: unknown) => {
        this.failure ??= { error };
        this.running -= 1;
        this.queue.close();
      },
    );
  }

  async *read(): AsyncIterable<AgentSignal> {
    yield* this.queue;
    if (this.failure !== undefined) throw this.failure.error;
  }

  private finish(): void {
    this.running -= 1;
    if (this.running === 0) this.queue.close();
  }
}
