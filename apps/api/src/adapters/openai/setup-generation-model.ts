import type { SetupGenerationModel } from '../../ports/setup-generation.js';
import {
  createOpenAiChatClient,
  type OpenAiChatConfig,
} from '../models/openai-chat.js';
import { openAiAnswerSchema } from './structured-output.js';

/**
 * Generation's questions whose model is OpenAI's (the workflow drafts,
 * `WORKFLOW_MODEL`, 2026-11-09), asked of Azure OpenAI (2026-11-10), through
 * OpenAI's chat completions with strict structured output. The chat client sends no answer budget -- for a reasoning model
 * it would cap its reasoning too -- and never retries: the call runs inside
 * `step.ai.wrap`, and Inngest retries the step.
 */

export interface OpenAiSetupGenerationModelConfig {
  /** Which OpenAI API answers: OpenAI's own, or an Azure OpenAI resource. */
  readonly provider: OpenAiChatConfig['provider'];
  /** That API's address (`OpenAiChatConfig.baseUrl`), or a replay's. */
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly requestTimeoutMs: number;
}

export function createOpenAiSetupGenerationModel(
  config: OpenAiSetupGenerationModelConfig,
): SetupGenerationModel {
  const chat = createOpenAiChatClient({
    provider: config.provider,
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    requestTimeoutMs: config.requestTimeoutMs,
  });

  return {
    provider: config.provider,
    async ask(question) {
      const reply = await chat.ask({
        model: question.model,
        system: question.system,
        user: question.user,
        answerSchema: {
          name: 'workflow',
          schema: openAiAnswerSchema(question.schema),
        },
      });
      // The chat client throws for every answer that did not finish (a
      // refusal, a filtered or cut-off answer), so a reply is a finished one.
      return {
        finished: true,
        stopReason: null,
        text: reply.text,
        model: reply.model,
        requestId: reply.requestId,
        usage: reply.usage ?? null,
      };
    },
  };
}
