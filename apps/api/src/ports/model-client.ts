import type { AccountRefusal } from '@agentrail/simulation-tokens/provider-refusal';

/**
 * One question to a language model, through whichever provider a model route
 * names (`provider:model`, read by `adapters/models/router.ts`). A question
 * that uses it -- the readiness summary, product term and company category --
 * is written once, against this, and every provider answers it the same way:
 * moving a question to another provider is a change of route, not of code.
 *
 * Retries belong to the job that asks, so a client never retries: a failure
 * worth asking again about throws `ModelProviderError` with `retriable`, and
 * one no retry can fix throws it without.
 */
export interface ModelClient {
  /** The provider, as a route names it. */
  readonly provider: ModelProvider;
  ask(question: ModelQuestion): Promise<ModelReply>;
}

/** The providers a route can name. */
export const MODEL_PROVIDERS = ['anthropic', 'openai', 'azure'] as const;
export type ModelProvider = (typeof MODEL_PROVIDERS)[number];

/** The provider a model route (`provider:model`) names, if it is one of these. */
export function routeProviderOf(route: string): ModelProvider | undefined {
  const named = route.slice(0, route.indexOf(':'));
  return MODEL_PROVIDERS.find((known) => known === named);
}

export interface ModelQuestion {
  /** As the provider names it: Anthropic's model id, OpenAI's, Azure's deployment. */
  readonly model: string;
  readonly system: string;
  readonly user: string;
  /**
   * A JSON answer constrained to this schema through the provider's
   * structured output; absent, a plain-text answer. `name` is the schema's
   * own name, which OpenAI's structured output requires.
   */
  readonly answerSchema?: {
    readonly name: string;
    readonly schema: Readonly<Record<string, unknown>>;
  };
  /**
   * The most tokens the answer may take, where the provider takes one (the
   * answer's own ceiling, not a cost: only the tokens written are billed).
   * Absent, the client's own short default.
   */
  readonly maxTokens?: number;
  /** Aborts the call when the request that asked for it ends. */
  readonly signal?: AbortSignal;
}

export interface ModelReply {
  /** The answer's text: the JSON itself when a schema was asked for. */
  readonly text: string;
  /**
   * The model the provider says answered: Anthropic's `model`, the chat
   * completion's `model` (for Azure, the deployment's model and version).
   */
  readonly model: string;
  /** The provider's id for the request, which its support can look up. */
  readonly requestId: string | null;
  /** The tokens the provider billed, when its response says. */
  readonly usage?: ModelUsage;
}

/**
 * The tokens a provider billed one answer, in one shape for every provider
 * and every reader (spend, logs, the judging benchmark): the input it read
 * fresh, what it wrote, and the input it read from or wrote to its prompt
 * cache. A count the provider leaves out of its response is none.
 */
export interface ModelUsage {
  /** Input read fresh: the cache's reads and writes are not in it. */
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
}

/**
 * A call the provider answered and billed: what spend is recorded from,
 * whether the answer was usable (the reply) or not (a refusal, a cut-off,
 * a filtered answer: `ModelProviderError.answered`).
 */
export interface AnsweredCall {
  /** The model the provider says answered. */
  readonly model: string;
  readonly requestId: string | null;
  readonly usage: ModelUsage;
}

/**
 * A question's fixed model, naming its provider as data: the composition
 * root (`app.ts`) reads `provider` once at startup to pick the question's
 * adapter, and the question sends `id` -- for Azure, its deployment's name.
 */
export interface QuestionModel {
  readonly provider: ModelProvider;
  readonly id: string;
}

/**
 * The provider could not answer. `failure` names it in the provider's terms
 * -- an HTTP status, its error type and code, a refusal, an answer of the
 * wrong shape -- never the question's content; `providerRef` is the
 * provider's request id when it answered; `accountRefusal` says the provider
 * refused the account itself (no credit, no quota).
 */
export class ModelProviderError extends Error {
  override readonly name = 'ModelProviderError';

  constructor(
    readonly provider: ModelProvider,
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
      /**
       * The answer was complete and billed but unusable (a refusal, a
       * cut-off, a filtered answer): its spend is recorded all the same.
       */
      readonly answered?: AnsweredCall;
      /**
       * The provider refused the account itself: no credit or no quota
       * (`@agentrail/simulation-tokens/provider-refusal`, the rule the
       * credential gateway shares). Only we can fix it, so a job stops on it
       * instead of treating it as one failed question.
       */
      readonly accountRefusal?: AccountRefusal;
    },
  ) {
    super(`${provider} could not answer: ${failure}`, options);
    this.status = options?.status ?? null;
    this.code = options?.code ?? null;
    this.answered = options?.answered ?? null;
    this.accountRefusal = options?.accountRefusal ?? null;
  }

  /** Absent when the request did not complete or the answer was unusable. */
  readonly status: number | null;
  /** Absent when the provider named none. */
  readonly code: string | null;
  /** Absent when the provider billed no answer. */
  readonly answered: AnsweredCall | null;
  /** Absent for any failure but a refusal of the account. */
  readonly accountRefusal: AccountRefusal | null;
}
