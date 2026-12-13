/**
 * Where an agent journey runs: a fresh, throwaway machine outside our
 * network, one per journey, gone when the journey ends or its time limit
 * passes (decided 2026-10-12: Vercel Sandbox).
 */
export interface JourneySandboxes {
  /**
   * Starts the journey's machine and, on it, `program` in the background, and
   * returns once it has started. `dependencies` are installed beside it
   * first, at exactly these versions.
   */
  start(input: {
    readonly journeyId: string;
    readonly program: {
      readonly fileName: string;
      readonly source: Buffer;
      readonly dependencies: Readonly<Record<string, string>>;
    };
    readonly environment: Readonly<Record<string, string>>;
    /**
     * Headers the machine's network puts on its calls to each host, so a
     * secret is used without ever entering the machine.
     */
    readonly credentialHeaders: Readonly<
      Record<string, Readonly<Record<string, string>>>
    >;
  }): Promise<void>;
  /** Stops the journey's machine; one already gone is left as it is. */
  stop(journeyId: string): Promise<void>;
}

/**
 * The sandbox service refused or failed the start: the journey never ran.
 * `message` is the service's own words, which name the step that failed.
 */
export class JourneySandboxStartError extends Error {
  override readonly name = 'JourneySandboxStartError';
}

/**
 * How long the provider keeps a journey's sandbox before stopping it itself:
 * Vercel's own default, kept (decided 2026-10-12). The journey token expires
 * with it, and the journey's check runs after it.
 */
export const JOURNEY_SANDBOX_TIME_LIMIT_MS = 5 * 60 * 1000;
