import type { ModelProvider, ModelUsage } from './model-client.js';

/**
 * The Brand Vault's model questions:
 * the list questions, resolve and extraction, each a closed question whose
 * answer is JSON in its schema. The research functions call it inside
 * `step.ai.wrap`, so a page's text is read and sent inside the step and never
 * enters run state. Each adapter talks to one provider and is the one file
 * that knows its wire rules: its structured-output schema rules, its token
 * limit, its stop reasons.
 *
 * A request the provider refused or could not complete throws
 * `ModelProviderError` (ports/model-client.ts), with `retriable` saying
 * whether asking again could help. A completed request is returned as it
 * stopped: the caller decides what an unfinished answer means.
 */
export interface BrandVaultModel {
  /** The provider that answers, as a route names it. */
  readonly provider: ModelProvider;
  ask(question: BrandVaultQuestion): Promise<BrandVaultReply>;
}

/**
 * The adapter each question is asked through, picked once at startup by the
 * composition root from the question's own model (`app.ts`).
 */
export interface BrandVaultModels {
  readonly profile: BrandVaultModel;
  readonly siteReader: BrandVaultRole;
  readonly jobLister: BrandVaultRole;
  readonly steps: BrandVaultModel;
  readonly resolve: BrandVaultModel;
  readonly extraction: BrandVaultModel;
}

/**
 * How a question is laid out for its model's family, as that family's
 * prompting guide describes: the documents first (Anthropic's) or a
 * developer message (OpenAI's).
 */
export type BrandVaultLayout = 'documents_first' | 'developer_message';

/**
 * A question whose model is a setting (the understanding's site reader and
 * job lister): its adapter, the model id it sends, and its layout, all picked
 * by the composition root from the configured route, so the research
 * function never sees a provider.
 */
export interface BrandVaultRole {
  readonly model: BrandVaultModel;
  readonly modelId: string;
  readonly layout: BrandVaultLayout;
}

export interface BrandVaultQuestion {
  /** The model id: a question's constant, or its role's setting. */
  readonly model: string;
  readonly system: string;
  readonly user: string;
  /**
   * The answer's JSON Schema, as `z.toJSONSchema` writes it. The adapter
   * makes it fit its provider's structured output.
   */
  readonly schema: Readonly<Record<string, unknown>>;
  /**
   * The answer's output-token ceiling, set only by a question whose answer
   * outgrows the adapter's own. A provider that takes no ceiling ignores it.
   */
  readonly maxTokens?: number;
}

export interface BrandVaultReply {
  /** Whether the model finished its answer. */
  readonly finished: boolean;
  /**
   * Why the model stopped, in the provider's words, when it says: read only
   * to report an unfinished answer.
   */
  readonly stopReason: string | null;
  /** The answer's text, null when the response has none. */
  readonly text: string | null;
  /** The model the provider says answered. */
  readonly model: string;
  /** The provider's id for the request, which its support can look up. */
  readonly requestId: string | null;
  /** The tokens the provider billed, when its response says. */
  readonly usage: ModelUsage | null;
}
