import type Anthropic from '@anthropic-ai/sdk';

import type { AnsweredCall } from '../../ports/model-client.js';

/**
 * A Messages API answer as a billed call: the model Anthropic says answered
 * and its four counts. Anthropic's `input_tokens` already leaves the cache's
 * reads and writes out, and it omits a cache count that is none.
 */
export function anthropicAnswered(
  message: Anthropic.Message,
  requestId: string | null,
): AnsweredCall {
  return {
    model: message.model,
    requestId,
    usage: {
      inputTokens: message.usage.input_tokens,
      outputTokens: message.usage.output_tokens,
      cacheReadTokens: message.usage.cache_read_input_tokens ?? 0,
      cacheWriteTokens: message.usage.cache_creation_input_tokens ?? 0,
    },
  };
}
