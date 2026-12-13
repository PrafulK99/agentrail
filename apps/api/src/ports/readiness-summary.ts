import type { SummaryFacts } from '@agentrail/agent-readiness';

import type { ModelProvider } from './model-client.js';

/**
 * Writes a scored scan's one-line summary from the facts code picked from its
 * result, and from nothing else.
 *
 * Retries belong to the job that asks, so an adapter never retries: a
 * failure worth asking again about throws `SummaryProviderError` with
 * `retriable`, and one no retry can fix throws it without.
 */
export interface SummaryWriter {
  write(model: string, facts: SummaryFacts): Promise<string>;
}

/**
 * The provider could not write the sentence. `failure` names it in the
 * provider's terms -- an HTTP status, an answer of the wrong shape -- never
 * provider text; `providerRef` is the provider's request id when it answered.
 */
export class SummaryProviderError extends Error {
  override readonly name = 'SummaryProviderError';

  constructor(
    readonly provider: ModelProvider,
    readonly retriable: boolean,
    readonly failure: string,
    readonly providerRef: string | null,
    options?: ErrorOptions & {
      /** The provider's HTTP status, when it answered with one. */
      readonly status?: number;
    },
  ) {
    super(`Writing the readiness summary failed: ${failure}`, options);
    this.status = options?.status ?? null;
  }

  /** Absent when the request did not complete or the answer was unusable. */
  readonly status: number | null;
}
