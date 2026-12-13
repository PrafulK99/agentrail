import type {
  ModelProviderError,
  ModelQuestion,
  ModelReply,
} from './model-client.js';

/**
 * The models a run's default persona speaks through: Gemma for its words,
 * one system text, one user message, one reply; Claude for its choices. A
 * rate limit is waited out and the call asked again, as the credential
 * gateway does for every simulation provider; any other failure is the
 * answer, and the image decides what to do with it.
 */

/** What bounds a persona call and hears of its waits; the route sets both. */
export interface PersonaCallBounds {
  /**
   * When the request that asked must have its answer (epoch ms): no rate
   * limit is waited out past it, so the last refusal reaches the caller.
   */
  readonly answerBy: number;
  /**
   * Told of each rate limit before it is waited out, so a call that
   * succeeds after waiting still leaves the refusal on record.
   */
  readonly onRefusal: (
    refusal: PersonaProviderError | ModelProviderError,
  ) => void;
}

export interface PersonaChatRequest extends PersonaCallBounds {
  /** The Workers AI model path, `@cf/<vendor>/<model>`. */
  readonly model: string;
  readonly system: string;
  readonly user: string;
  /** Aborts the call when the request that asked for it ends. */
  readonly signal?: AbortSignal;
}

export interface PersonaChatReply {
  /** The model's text, as it wrote it. */
  readonly text: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface PersonaChat {
  reply(request: PersonaChatRequest): Promise<PersonaChatReply>;
}

/**
 * Claude, choosing what kind of answer the agent needs, the link in an email
 * and the nodes of a page: a model question, bounded as the words are.
 * Failures are the model port's `ModelProviderError`.
 */
export interface PersonaChooser {
  ask(question: ModelQuestion & PersonaCallBounds): Promise<ModelReply>;
}

/**
 * The model could not answer. `retriable` says whether asking again could
 * help, for the logs: past a rate limit's wait, nothing here asks again. `failure` names it in the provider's terms --
 * an HTTP status, an answer of the wrong shape -- never provider text;
 * `providerRef` is Cloudflare's request id (`cf-ray`) when it answered.
 * `provider` is Clef's (`ClefProviderError`), the same Workers AI account,
 * and makes each (status, code or failure) its own Sentry issue
 * (`providerFingerprint`): a changed token's 401 is not hidden inside an
 * earlier capacity refusal.
 */
export class PersonaProviderError extends Error {
  override readonly name = 'PersonaProviderError';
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
    super(`The persona's model failed: ${failure}`, options);
    this.status = options?.status ?? null;
    this.code = options?.code ?? null;
  }

  /** Absent when the request did not complete or the answer was unusable. */
  readonly status: number | null;
  /** Absent when the provider named none. */
  readonly code: string | null;
}
