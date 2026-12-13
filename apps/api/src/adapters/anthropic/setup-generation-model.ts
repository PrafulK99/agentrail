import Anthropic from '@anthropic-ai/sdk';

import { ModelProviderError } from '../../ports/model-client.js';
import type { SetupGenerationModel } from '../../ports/setup-generation.js';
import { readAnthropicFailure } from './anthropic-errors.js';
import { anthropicAnswerSchema } from './structured-output.js';
import { anthropicAnswered } from './usage.js';

/**
 * Generation's questions whose model is Anthropic's, through its Messages API: structured
 * output with the question's JSON Schema, as the Brand Vault model does. No
 * SDK retries: the call runs inside `step.ai.wrap`, and Inngest retries the
 * step.
 */

const SDK_AUTOMATIC_RETRIES = 0;

export interface SetupGenerationModelConfig {
  readonly apiKey: string;
  /** `SETUP_GENERATION_MAX_TOKENS`: the answer's ceiling, thinking included. */
  readonly maxTokens: number;
  /** Overridden only to replay a captured response; unset in every real use. */
  readonly baseUrl?: string;
}

export function createSetupGenerationModel(
  config: SetupGenerationModelConfig,
): SetupGenerationModel {
  const client = new Anthropic({
    apiKey: config.apiKey,
    maxRetries: SDK_AUTOMATIC_RETRIES,
    ...(config.baseUrl ? { baseURL: config.baseUrl } : {}),
  });

  return {
    provider: 'anthropic',
    async ask(question) {
      const response = await client.messages
        .create({
          model: question.model,
          max_tokens: config.maxTokens,
          system: question.system,
          messages: [{ role: 'user', content: question.user }],
          output_config: {
            format: {
              type: 'json_schema',
              schema: anthropicAnswerSchema(question.schema),
            },
          },
        })
        .catch(translateError);
      const text = response.content.find((block) => block.type === 'text');
      return {
        finished: response.stop_reason === 'end_turn',
        stopReason: response.stop_reason,
        text: text?.text ?? null,
        ...anthropicAnswered(response, response._request_id ?? null),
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
