import type {
  ReadinessLookupSource,
  ReadinessLookupSources,
  ReadinessLookups,
} from '@agentrail/contracts';

import type { ModelProvider } from './model-client.js';

/**
 * Outside lookups for readiness: what web search, Wikipedia and Wikidata,
 * package registries, MCP registries, skills.sh and AgentID's directory say
 * about the company a scan is of. One adapter per source answers in the source's own
 * stored shape (`lookups.ts` in the contracts).
 *
 * Retries belong to the job that asks, so an adapter never retries: a
 * failure worth asking again about throws `LookupProviderError` with
 * `retriable`, and one no retry can fix throws it without.
 */

/** Who is looked up: the company's domain and its name. */
export type LookupSubject = ReadinessLookups['subject'];

/**
 * What a source is asked with: the subject, and the main product term the
 * brand search adds to the name (null searches the name alone).
 */
export interface LookupQuery extends LookupSubject {
  readonly productTerm: string | null;
}

/**
 * The sources a scan asks one way: with the query. Go, mcp.so and the
 * ChatGPT app directory offer no interface to ask, and GitHub searches code
 * only for a signed-in caller; `npm-bin` is asked after npm, about the
 * packages npm's search found.
 */
export type AskedLookupSource = Exclude<
  ReadinessLookupSource,
  'go' | 'mcp-so' | 'chatgpt-apps' | 'github' | 'npm-bin'
>;

export type LookupAnswer<S extends AskedLookupSource | 'npm-bin'> = Extract<
  ReadinessLookupSources[S],
  { status: 'answered' }
>['answer'];

/**
 * Writes the company's main product term for the brand search from its
 * homepage: the term, or null when the page names no product. A failure
 * throws `ProductTermError`.
 */
export interface ProductTermWriter {
  write(
    model: string,
    input: {
      readonly company: string;
      readonly title: string;
      readonly text: string;
    },
  ): Promise<{ readonly model: string; readonly term: string | null }>;
}

/**
 * A source could not answer. `failure` names it in the provider's terms -- an
 * HTTP status, an answer of the wrong shape, or the source's own error
 * sentence when it holds nothing from the request (Parallel's); `providerRef`
 * is the provider's request id when it answered with one.
 */
export class LookupProviderError extends Error {
  override readonly name = 'LookupProviderError';

  constructor(
    readonly provider: string,
    readonly retriable: boolean,
    readonly failure: string,
    readonly providerRef: string | null,
    options?: ErrorOptions & {
      /** The provider's HTTP status, when it answered with one. */
      readonly status?: number;
    },
  ) {
    super(`Looking the company up on ${provider} failed: ${failure}`, options);
    this.status = options?.status ?? null;
  }

  /** Absent when the request did not complete or the answer was unusable. */
  readonly status: number | null;
}

/**
 * A source cannot be searched for this company at all: its search refuses
 * the name before looking (npm searches only 2 to 64 characters, skills.sh
 * 2 or more, so the company at `x.example` cannot be searched there). Nothing
 * failed, so nothing is reported: the source is recorded failed with
 * `sentence` as its cause, and the checks that need it say they could not
 * check.
 */
export class LookupNotSearchableError extends Error {
  override readonly name = 'LookupNotSearchableError';

  constructor(
    readonly provider: string,
    readonly sentence: string,
  ) {
    super(`Looking the company up on ${provider} is not possible: ${sentence}`);
  }
}

/**
 * The model could not write the brand search's product term. `failure` is
 * what the provider answered, its own error type (and Anthropic's sentence)
 * included; `providerRef` is its request id when it answered with one.
 */
export class ProductTermError extends Error {
  override readonly name = 'ProductTermError';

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
    super(`Writing the readiness product term failed: ${failure}`, options);
    this.status = options?.status ?? null;
  }

  /** Absent when the request did not complete or the answer was unusable. */
  readonly status: number | null;
}
