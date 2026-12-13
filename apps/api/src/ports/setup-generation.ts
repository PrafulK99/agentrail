import type { ModelProvider, ModelUsage } from './model-client.js';

/**
 * Generation's model questions: a workflow draft per capability and the scenarios per
 * workflow and per topic, each a closed question whose answer is JSON in its
 * schema. The generation function calls it inside `step.ai.wrap`, as the
 * Brand Vault does, so the vault slice is read and sent inside the
 * step and never enters run state. Each adapter talks to one provider and is
 * the one file that knows its wire rules: its structured-output schema
 * rules, its token limit, its stop reasons.
 *
 * A request the provider refused or could not complete throws
 * `ModelProviderError` (ports/model-client.ts), with `retriable` saying
 * whether asking again could help. A completed request is returned as it
 * stopped: the caller decides what an unfinished answer means.
 */
export interface SetupGenerationModel {
  /** The provider that answers, as a route names it. */
  readonly provider: ModelProvider;
  ask(question: SetupGenerationQuestion): Promise<SetupGenerationReply>;
}

/**
 * Generation's three adapters, picked once at startup by the composition
 * root from each question's model: the workflow drafts and the goal
 * (`WORKFLOW_MODEL`), the scenario asks (`SETUP_GENERATION_MODEL`) and their
 * check (`SCENARIO_ASK_CHECK_MODEL`).
 */
export interface SetupGenerationModels {
  readonly drafting: SetupGenerationModel;
  readonly scenario: SetupGenerationModel;
  readonly askCheck: SetupGenerationModel;
}

export interface SetupGenerationQuestion {
  /**
   * The model id: `WORKFLOW_MODEL` for a workflow draft,
   * `SETUP_GENERATION_MODEL` for the scenario questions.
   */
  readonly model: string;
  readonly system: string;
  readonly user: string;
  /**
   * The answer's JSON Schema, as `z.toJSONSchema` writes it. The adapter
   * makes it fit its provider's structured output.
   */
  readonly schema: Readonly<Record<string, unknown>>;
}

export interface SetupGenerationReply {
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
