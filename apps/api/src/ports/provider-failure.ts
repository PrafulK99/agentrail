import { isRetriableProviderFailure } from '../modules/onboarding/stage-events.js';
import type { ResearchProviderName } from './brand-research.js';

/**
 * The closed set of outcomes a provider adapter may report. Codes are written
 * to storage and to structured logs; none is ever projected into an API
 * response, because a customer cannot act on a provider status.
 *
 * `provider_not_configured` covers both an absent key and one the provider
 * rejects: neither is retriable, and both are fixed by changing configuration
 * rather than by asking again.
 *
 * `research_failed` is a run the provider itself reports as failed, kept
 * distinct from `research_unusable`: one says the research did not happen, the
 * other says the answer did not match the contract, and whoever reads the row
 * to explain a stuck workspace starts in a different place for each.
 *
 * `research_timed_out` is a run that never finished within the stage's
 * polling budget. Unlike `research_unavailable`, the provider answered every
 * look; the run simply never finished, so waiting longer is not the repair.
 */
export type ProviderFailureCode =
  | 'research_unavailable'
  | 'research_timed_out'
  | 'research_failed'
  | 'research_unusable'
  | 'generation_unavailable'
  | 'generation_unusable'
  | 'provider_not_configured';

/** What a research poll may report. Generation has no in-progress state. */
export type ResearchFailureCode = Extract<
  ProviderFailureCode,
  `research_${string}` | 'provider_not_configured'
>;

/** What a generation call may report. */
export type GenerationFailureCode = Extract<
  ProviderFailureCode,
  `generation_${string}` | 'provider_not_configured'
>;

/**
 * `code` is what the stage stores on the workspace; `failure` is what the
 * provider answered, in our message only. `providerRef` is the provider's own
 * reference for the failure, kept for logs and support conversations: a short
 * opaque identifier, never a message body. `retriable` comes from the code, so
 * the stage and the row agree on which failures are worth asking again about.
 */
abstract class OnboardingProviderError<
  Code extends ProviderFailureCode,
> extends Error {
  readonly retriable: boolean;

  constructor(
    stage: string,
    readonly code: Code,
    readonly failure: string,
    readonly providerRef: string | null = null,
    options?: ErrorOptions,
  ) {
    super(`${stage} failed: ${failure}`, options);
    this.retriable = isRetriableProviderFailure(code);
  }
}

/**
 * A research provider could not answer a gap, or its answer was unusable. The
 * provider is named, because a fact kind asks several and each fails alone.
 */
export class BrandResearchError extends OnboardingProviderError<ResearchFailureCode> {
  override readonly name = 'BrandResearchError';

  constructor(
    readonly provider: ResearchProviderName,
    code: ResearchFailureCode,
    failure: string,
    providerRef: string | null = null,
    options?: ErrorOptions,
  ) {
    super('Researching the brand', code, failure, providerRef, options);
  }
}

/** Anthropic could not generate the setup, or its answer was unusable. */
export class OnboardingGenerationError extends OnboardingProviderError<GenerationFailureCode> {
  override readonly name = 'OnboardingGenerationError';
  readonly provider = 'anthropic';

  constructor(
    code: GenerationFailureCode,
    failure: string,
    providerRef: string | null = null,
    options?: ErrorOptions,
  ) {
    super('Generating the setup', code, failure, providerRef, options);
  }
}
