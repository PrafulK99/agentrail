import Anthropic from '@anthropic-ai/sdk';

import type { BrandVaultModel } from '../../ports/brand-vault-model.js';
import { ModelProviderError } from '../../ports/model-client.js';
import { readAnthropicFailure } from './anthropic-errors.js';
import { anthropicAnswerSchema } from './structured-output.js';
import { anthropicAnswered } from './usage.js';

/**
 * The Brand Vault's questions whose model is Anthropic's, through its
 * Messages API: structured output
 * with the question's JSON Schema, and no forced `tool_choice`, which the 5.5
 * models refuse with a 400. Thinking is the model's default; it counts against
 * `max_tokens`, so the ceiling is generous, and a question whose answer is
 * longer sets its own (`maxTokens`). Every answer is streamed: the SDK refuses
 * a ceiling above about 21,000 tokens on a request that is not, and a long
 * answer sends no bytes until it ends on one that is not. No SDK retries: the
 * call runs inside `step.ai.wrap`, and Inngest retries the step.
 *
 * Nothing is prefilled: Anthropic's "Prompting best practices" (read
 * 2026-11-03,
 * https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices#migrating-away-from-prefilled-responses)
 * names structured outputs as the way to constrain the answer's format.
 */

const SDK_AUTOMATIC_RETRIES = 0;
const MAX_TOKENS = 16_000;

export interface BrandVaultModelConfig {
  readonly apiKey: string;
  /** Overridden only to replay a captured response; unset in every real use. */
  readonly baseUrl?: string;
}

export function createBrandVaultModel(
  config: BrandVaultModelConfig,
): BrandVaultModel {
  const client = new Anthropic({
    apiKey: config.apiKey,
    maxRetries: SDK_AUTOMATIC_RETRIES,
    ...(config.baseUrl ? { baseURL: config.baseUrl } : {}),
  });

  return {
    provider: 'anthropic',
    async ask(question) {
      const stream = client.messages.stream({
        model: question.model,
        max_tokens: question.maxTokens ?? MAX_TOKENS,
        system: question.system,
        messages: [{ role: 'user', content: question.user }],
        output_config: {
          format: {
            type: 'json_schema',
            schema: anthropicAnswerSchema(question.schema),
          },
        },
      });
      const response = await stream.finalMessage().catch(translateError);
      const text = response.content.find((block) => block.type === 'text');
      return {
        finished: response.stop_reason === 'end_turn',
        stopReason: response.stop_reason,
        text: text?.text ?? null,
        ...anthropicAnswered(response, stream.request_id ?? null),
      };
    },
  };
}

/** Anthropic's failure, in the model port's one error. */
function translateError(error: unknown): never {
  const failure = readAnthropicFailure(error);
  throw new ModelProviderError(
    'anthropic',
    failure.retriable,
    failure.said,
    failure.requestId,
    {
      cause: failure.cause,
      ...(failure.status === null ? {} : { status: failure.status }),
      ...(failure.accountRefusal === null
        ? {}
        : { accountRefusal: failure.accountRefusal }),
    },
  );
}
