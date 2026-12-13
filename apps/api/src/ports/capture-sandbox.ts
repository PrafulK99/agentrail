import type { BrandCaptureSandboxInput } from '@agentrail/contracts';

/**
 * Where a Brand Vault capture request is read when `BRAND_CAPTURE_PATH` is
 * `sandbox`: one throwaway machine per request, started from the collector
 * image, which runs the collector's capture entry and sends each document
 * and the results to the API itself. The
 * pattern of `DiscoverySandboxes`.
 */
export interface CaptureSandboxes {
  /** Starts the request's machine and, on it, the capture entry in the background. */
  start(input: {
    readonly captureRequestId: string;
    /** The entry's input, written to one file it reads. */
    readonly input: BrandCaptureSandboxInput;
    /** When Vercel stops the machine by itself. */
    readonly timeLimitMs: number;
    readonly vcpus: number;
    /**
     * Headers the machine's network puts on calls to a host, so the
     * request's token is used without entering the machine.
     */
    readonly credentialHeaders: readonly {
      readonly host: string;
      readonly pathPrefix?: string;
      readonly headers: Readonly<Record<string, string>>;
    }[];
  }): Promise<void>;
  /** Stops the request's machine; one already gone is left as it is. */
  stop(captureRequestId: string): Promise<void>;
}

/** Vercel asked us to wait: its quota, its allocation rate, or an image still being prepared. */
export class CaptureSandboxBusyError extends Error {
  override readonly name = 'CaptureSandboxBusyError';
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

/** Vercel refused the start for good: the capture never ran. */
export class CaptureSandboxStartError extends Error {
  override readonly name = 'CaptureSandboxStartError';
}

/**
 * Vercel failed the start in a way a later try can pass: a 5xx, or no answer
 * at all. Not caught by the capture's service, so the function's step throws
 * and Inngest tries the start again; the start is safe to repeat (the
 * sandbox is named for the request, and a running entry is never started
 * twice).
 */
export class CaptureSandboxUnavailableError extends Error {
  override readonly name = 'CaptureSandboxUnavailableError';
}
