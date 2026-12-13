/**
 * Clef, Cloudflare's decision model through Workers AI: it picks options
 * rather than writing text. A yes/no is a `noul` question; a pick is a
 * `choice` among named options, each described. Readiness's site facts ask
 * it here; simulation judging asks it through its own port
 * (`ports/simulation-judging.ts`).
 *
 * Retries belong to the job that asks, so an adapter never retries: a
 * failure worth asking again about throws `ClefProviderError` with
 * `retriable`, and one no retry can fix throws it without.
 */

export type ClefQuestion =
  | { readonly type: 'noul'; readonly instructions: string }
  | {
      readonly type: 'choice';
      readonly instructions: string;
      readonly criteria: Readonly<Record<string, string>>;
    };

/** One closed question about what `state` describes, and nothing else. */
export interface ClefDecision {
  readonly model: string;
  /** `yes`/`no` for a `noul` question, otherwise the picked option's name. */
  readonly answer: string;
}

export interface ClefDecider {
  decide(
    model: string,
    form: { readonly state: string; readonly question: ClefQuestion },
  ): Promise<ClefDecision>;
}

/**
 * Clef could not answer. `failure` names it in the provider's terms -- an
 * HTTP status, an answer of the wrong shape -- never provider text;
 * `providerRef` is Cloudflare's request id (`cf-ray`) when it answered.
 */
export class ClefProviderError extends Error {
  override readonly name = 'ClefProviderError';
  readonly provider = 'cloudflare';

  constructor(
    readonly retriable: boolean,
    readonly failure: string,
    readonly providerRef: string | null,
    options?: ErrorOptions & {
      /** The provider's HTTP status, when it answered with one. */
      readonly status?: number;
      /**
       * The provider's own name for the failure -- an error type or code
       * (`rate_limit_error`, `3040`) -- never its sentence, which can name the
       * account: safe to show a customer.
       */
      readonly code?: string;
    },
  ) {
    super(`Asking Clef a question failed: ${failure}`, options);
    this.status = options?.status ?? null;
    this.code = options?.code ?? null;
  }

  /** Absent when the request did not complete or the answer was unusable. */
  readonly status: number | null;
  /** Absent when the provider named none. */
  readonly code: string | null;
}
