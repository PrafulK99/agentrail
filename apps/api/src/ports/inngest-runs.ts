/**
 * What Inngest says about one function run, by its run id: still running,
 * ended (and how, and when), or unknown to it. The Brand Vault's gone-runs
 * sweep asks it about the run that owns an unended row.
 */
export type InngestRunState =
  | { readonly kind: 'running' }
  | {
      readonly kind: 'ended';
      readonly status: 'completed' | 'failed' | 'cancelled';
      /** When Inngest ended the run; null when it did not say. */
      readonly endedAt: Date | null;
    }
  /** Inngest holds no run with this id. */
  | { readonly kind: 'not_found' };

export interface InngestRuns {
  /** Throws `InngestRunStatusError`. */
  status(runId: string): Promise<InngestRunState>;
}

/**
 * Inngest could not say. `failure` is what it answered, in its own words;
 * `retriable` says whether asking again can help: a busy or broken API can,
 * a refused key cannot.
 */
export class InngestRunStatusError extends Error {
  override readonly name = 'InngestRunStatusError';
  readonly provider = 'inngest';

  constructor(
    readonly retriable: boolean,
    readonly failure: string,
    options?: ErrorOptions,
  ) {
    super(`Reading an Inngest run's status failed: ${failure}`, options);
  }
}
