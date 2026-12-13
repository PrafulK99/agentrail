import { JSONParser } from '@streamparser/json';
import { z } from 'zod';

import { usageAfter, type CallUsage } from './provider-usage.js';

const count = z.int().nonnegative();
const chatUsage = z.object({
  prompt_tokens: count,
  completion_tokens: count,
  prompt_tokens_details: z
    .object({
      cached_tokens: count.optional(),
      cache_write_tokens: count.optional(),
    })
    .nullish(),
  completion_tokens_details: z
    .object({ reasoning_tokens: count.optional() })
    .nullish(),
});

export function createJsonUsageReader() {
  const fields: Record<string, unknown> = {};
  const parser = new JSONParser({
    paths: [
      '$.type',
      '$.object',
      '$.model',
      '$.modelVersion',
      '$.status',
      '$.usage',
      '$.usageMetadata',
    ],
    keepStack: false,
  });
  parser.onValue = ({ key, value }) => {
    if (typeof key === 'string') fields[key] = value;
  };

  function usage(): CallUsage | undefined {
    if (fields.usageMetadata !== undefined)
      return usageAfter(fields, undefined);
    if (fields.usage == null) return undefined;
    if (fields.type === 'message') {
      return usageAfter({ type: 'message_start', message: fields }, undefined);
    }
    if (fields.object === 'response') {
      return usageAfter(
        { type: 'response.completed', response: fields },
        undefined,
      );
    }
    if (fields.object === 'chat.completion') {
      const model = z.string().min(1).parse(fields.model);
      const reported = chatUsage.parse(fields.usage);
      const cacheRead = reported.prompt_tokens_details?.cached_tokens ?? 0;
      const cacheWrite =
        reported.prompt_tokens_details?.cache_write_tokens ?? 0;
      return {
        model,
        inputTokens: reported.prompt_tokens - cacheRead - cacheWrite,
        outputTokens: reported.completion_tokens,
        cacheReadTokens: cacheRead,
        cacheWriteTokens: cacheWrite,
        reasoningTokens:
          reported.completion_tokens_details?.reasoning_tokens ?? null,
      };
    }
    return undefined;
  }

  return {
    write: (chunk: Buffer) => parser.write(chunk),
    finish(complete: boolean) {
      if (complete && !parser.isEnded) parser.end();
      return {
        usage: usage(),
        completed:
          complete &&
          fields.status !== 'incomplete' &&
          fields.status !== 'failed',
      };
    },
  };
}
