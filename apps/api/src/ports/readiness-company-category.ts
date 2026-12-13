import type { ModelProvider } from './model-client.js';

/**
 * Names and categorises a community company from its
 * homepage as a public scan read it: one category from the operators' list,
 * or none, and the company's own name, or none.
 *
 * Retries belong to the job that asks, so an adapter never retries: a
 * failure worth asking again about throws `CompanyCategoryProviderError`
 * with `retriable`, and one no retry can fix throws it without.
 */
export interface CompanyCategoryWriter {
  write(
    model: string,
    input: {
      readonly domain: string;
      readonly title: string;
      readonly text: string;
      readonly categories: readonly {
        readonly name: string;
        readonly description: string | null;
      }[];
    },
  ): Promise<{
    /** One of the categories' names, or null for none. */
    readonly category: string | null;
    readonly name: string | null;
  }>;
}

/**
 * The provider could not answer. `failure` names it in the provider's terms
 * -- an HTTP status, an answer of the wrong shape -- never provider text;
 * `providerRef` is the provider's request id when it answered.
 */
export class CompanyCategoryProviderError extends Error {
  override readonly name = 'CompanyCategoryProviderError';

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
    super(`Naming and categorising the company failed: ${failure}`, options);
    this.status = options?.status ?? null;
  }

  /** Absent when the request did not complete or the answer was unusable. */
  readonly status: number | null;
}
