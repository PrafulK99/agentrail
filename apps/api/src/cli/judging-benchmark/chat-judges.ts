import { z } from 'zod';

import { InvariantViolationError } from '../../errors/index.js';
import type { ModelQuestion, ModelReply } from '../../ports/model-client.js';
import type { QuestionAsker } from '../../modules/simulation-judging/questions.js';

/**
 * The benchmark's own calls to the candidate families production does not
 * ask: Google, open-weights models through OpenRouter, and
 * a Workers AI chat model. Each sends the question exactly as production
 * renders it (system prompt, message, answer schema) with the provider's
 * structured output, and hands back the answer's text, the model that
 * answered and the tokens it used; judging's own `askQuestion` reads and
 * gates the answer. Production's providers (Anthropic, Azure OpenAI) are
 * asked through the model router instead. Keys are the operator's own.
 * Nothing here retries; `ask` does.
 */

export type ChatProvider = 'google' | 'openrouter' | 'workers-ai';

export interface ChatKeys {
  readonly google?: string;
  readonly openrouter?: string;
  readonly cloudflare?: {
    readonly accountId: string;
    readonly apiToken: string;
  };
}

/** A candidate's call failed; `retriable` when asking again may answer. */
export class BenchmarkCallError extends Error {
  override readonly name = 'BenchmarkCallError';

  constructor(
    readonly provider: ChatProvider,
    readonly retriable: boolean,
    failure: string,
    options?: ErrorOptions,
  ) {
    super(`Asking a benchmark candidate failed: ${failure}`, options);
  }
}

/** A key the candidate's provider needs is not set. */
export class BenchmarkKeyMissingError extends Error {
  override readonly name = 'BenchmarkKeyMissingError';
}

const REQUEST_TIMEOUT_MS = 60_000;

const openAiResponseSchema = z.object({
  model: z.string(),
  choices: z
    .array(z.object({ message: z.object({ content: z.string().nullable() }) }))
    .min(1),
  usage: z.object({
    prompt_tokens: z.number().int(),
    completion_tokens: z.number().int(),
    prompt_tokens_details: z
      .object({ cached_tokens: z.number().int().optional() })
      .nullish(),
  }),
});

const googleResponseSchema = z.object({
  modelVersion: z.string(),
  candidates: z
    .array(
      z.object({
        content: z.object({
          parts: z.array(z.object({ text: z.string() })).min(1),
        }),
      }),
    )
    .min(1),
  usageMetadata: z.object({
    promptTokenCount: z.number().int(),
    candidatesTokenCount: z.number().int().optional(),
    cachedContentTokenCount: z.number().int().optional(),
  }),
});

export function createChatAsker(
  provider: ChatProvider,
  keys: ChatKeys,
): QuestionAsker {
  return {
    async ask(question: ModelQuestion): Promise<ModelReply> {
      const schema = question.answerSchema;
      if (schema === undefined) {
        throw new InvariantViolationError(
          'a judging question always asks for a JSON answer',
        );
      }
      if (provider === 'google') {
        const key = keys.google;
        if (key === undefined) throw missing('GEMINI_API_KEY');
        const body = await post(
          provider,
          `https://generativelanguage.googleapis.com/v1beta/models/${question.model}:generateContent`,
          { 'x-goog-api-key': key },
          {
            systemInstruction: { parts: [{ text: question.system }] },
            contents: [{ role: 'user', parts: [{ text: question.user }] }],
            generationConfig: {
              responseMimeType: 'application/json',
              responseJsonSchema: schema.schema,
            },
          },
        );
        const parsed = readAs(provider, googleResponseSchema, body);
        return {
          text: parsed.candidates[0]?.content.parts[0]?.text ?? '',
          model: parsed.modelVersion,
          requestId: null,
          // The prompt count holds the cached part too.
          usage: {
            inputTokens:
              parsed.usageMetadata.promptTokenCount -
              (parsed.usageMetadata.cachedContentTokenCount ?? 0),
            outputTokens: parsed.usageMetadata.candidatesTokenCount ?? 0,
            cacheReadTokens: parsed.usageMetadata.cachedContentTokenCount ?? 0,
            cacheWriteTokens: 0,
          },
        };
      }
      const { url, headers } = openAiCompatible(provider, keys);
      const body = await post(provider, url, headers, {
        model: question.model,
        messages: [
          { role: 'system', content: question.system },
          { role: 'user', content: question.user },
        ],
        response_format: {
          type: 'json_schema',
          json_schema: {
            name: schema.name,
            schema: schema.schema,
            strict: true,
          },
        },
      });
      const parsed = readAs(provider, openAiResponseSchema, body);
      return {
        text: parsed.choices[0]?.message.content ?? '',
        model: parsed.model,
        requestId: null,
        // The prompt count holds the cached part too.
        usage: {
          inputTokens:
            parsed.usage.prompt_tokens -
            (parsed.usage.prompt_tokens_details?.cached_tokens ?? 0),
          outputTokens: parsed.usage.completion_tokens,
          cacheReadTokens:
            parsed.usage.prompt_tokens_details?.cached_tokens ?? 0,
          cacheWriteTokens: 0,
        },
      };
    },
  };
}

function openAiCompatible(
  provider: Exclude<ChatProvider, 'google'>,
  keys: ChatKeys,
): { readonly url: string; readonly headers: Record<string, string> } {
  switch (provider) {
    case 'openrouter':
      if (keys.openrouter === undefined) throw missing('OPENROUTER_API_KEY');
      return {
        url: 'https://openrouter.ai/api/v1/chat/completions',
        headers: { authorization: `Bearer ${keys.openrouter}` },
      };
    case 'workers-ai':
      if (keys.cloudflare === undefined) {
        throw missing('CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN');
      }
      return {
        url: `https://api.cloudflare.com/client/v4/accounts/${keys.cloudflare.accountId}/ai/v1/chat/completions`,
        headers: { authorization: `Bearer ${keys.cloudflare.apiToken}` },
      };
  }
}

function missing(keys: string): BenchmarkKeyMissingError {
  return new BenchmarkKeyMissingError(
    `Asking a benchmark candidate failed: it needs ${keys}, which is not set`,
  );
}

async function post(
  provider: ChatProvider,
  url: string,
  headers: Readonly<Record<string, string>>,
  body: unknown,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error: unknown) {
    // A dropped connection or the timeout: asking again may answer.
    if (error instanceof TypeError || error instanceof DOMException) {
      throw new BenchmarkCallError(provider, true, error.message, {
        cause: error,
      });
    }
    throw error;
  }
  if (!response.ok) {
    // The status only: some providers repeat what was sent in their message.
    throw new BenchmarkCallError(
      provider,
      response.status === 429 || response.status >= 500,
      `${provider} answered ${String(response.status)}`,
    );
  }
  try {
    return await response.json();
  } catch (error: unknown) {
    // The body broke off or timed out (asking again may answer), or was not JSON.
    if (error instanceof TypeError || error instanceof DOMException) {
      throw new BenchmarkCallError(provider, true, error.message, {
        cause: error,
      });
    }
    if (error instanceof SyntaxError) {
      throw new BenchmarkCallError(
        provider,
        false,
        `${provider}'s response was not JSON`,
        { cause: error },
      );
    }
    throw error;
  }
}

function readAs<T>(
  provider: ChatProvider,
  schema: z.ZodType<T>,
  body: unknown,
): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new BenchmarkCallError(
      provider,
      false,
      `${provider}'s response did not have the expected shape`,
      { cause: parsed.error },
    );
  }
  return parsed.data;
}
