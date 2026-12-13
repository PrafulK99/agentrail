import type { AttemptRecorderInput } from '@agentrail/contracts';

/**
 * Where a brand discovery attempt runs: one throwaway machine per attempt,
 * started from the discovery image, which holds the recorder that drives the
 * agent and uploads the attempt's record.
 */
export interface DiscoverySandboxes {
  /**
   * Starts the attempt's machine from the discovery image and, on it, the
   * recorder in the background; returns once it has started.
   */
  start(input: {
    readonly attemptId: string;
    /** The recorder's input, written to one file the recorder reads and deletes. */
    readonly input: AttemptRecorderInput;
    /** When Vercel stops the machine by itself. */
    readonly timeLimitMs: number;
    readonly vcpus: number;
    /**
     * Headers the machine's network puts on calls to a host, so a secret is
     * used without entering the machine. `pathPrefix` narrows the rule.
     */
    readonly credentialHeaders: readonly {
      readonly host: string;
      readonly pathPrefix?: string;
      readonly headers: Readonly<Record<string, string>>;
    }[];
  }): Promise<void>;
  /** Stops the attempt's machine; one already gone is left as it is. */
  stop(attemptId: string): Promise<void>;
}

/** Vercel asked us to wait: its quota, its allocation rate, or an image still being prepared. */
export class DiscoverySandboxBusyError extends Error {
  override readonly name = 'DiscoverySandboxBusyError';
  /** When Vercel said to ask again; undefined when it gave no time. */
  readonly retryAt: Date | undefined;

  constructor(
    message: string,
    retryAt: Date | undefined,
    options?: { readonly cause?: unknown },
  ) {
    super(message, options);
    this.retryAt = retryAt;
  }
}

/** Vercel refused the start for good: the attempt never ran. */
export class DiscoverySandboxStartError extends Error {
  override readonly name = 'DiscoverySandboxStartError';
}

/**
 * Vercel failed the start in a way a later try can pass: a 5xx, or no answer
 * at all. Not caught by the attempt's service, so the function's step throws
 * and Inngest tries the start again; the start is safe to repeat (the
 * sandbox is named for the attempt, and a running recorder is never started
 * twice).
 */
export class DiscoverySandboxUnavailableError extends Error {
  override readonly name = 'DiscoverySandboxUnavailableError';
}
