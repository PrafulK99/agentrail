import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';

import {
  ModelProviderError,
  type ModelClient,
  type ModelQuestion,
  type ModelReply,
} from '../../ports/model-client.js';
import type { PersonaChooser } from '../../ports/simulation-persona.js';
import {
  noAnswer,
  readAnthropicFailure,
} from '../anthropic/anthropic-errors.js';
import { anthropicAnswered } from '../anthropic/usage.js';
import { retryAfterMs, waitOutRateLimits } from '../rate-limit-wait.js';

/**
 * Anthropic's Messages API, through the official SDK with no base-URL
 * override in real use, for the router's short questions: as the
 * product-term and category labs asked them, thinking off (a few words or a
 * small JSON answer needs none, and Claude Haiku 5.5 rejects a non-default
 * temperature), structured output when a schema is asked for, and no SDK
 * retries -- the job that asks owns retries.
 */

const SDK_AUTOMATIC_RETRIES = 0;
/** Room for a sentence or a small JSON answer, with margin. */
const MAX_TOKENS = 256;

export interface AnthropicMessagesConfig {
  readonly apiKey: string;
  readonly requestTimeoutMs: number;
  /** Overridden only to replay a captured response; unset in every real use. */
  readonly baseUrl?: string;
}

/**
 * What an agent running outside this API (Claude Code in a brand discovery
 * sandbox) needs to reach Anthropic: the host its calls go to and the header
 * the sandbox's network puts the key in on the way out, so the key never
 * enters the machine. Anthropic's own API, as Claude Code calls it.
 */
export function anthropicAgentAccess(apiKey: string): {
  readonly host: string;
  readonly headers: Readonly<Record<string, string>>;
} {
  return { host: 'api.anthropic.com', headers: { 'x-api-key': apiKey } };
}

export function createAnthropicMessagesClient(
  config: AnthropicMessagesConfig,
): ModelClient {
  const client = anthropicOf(config);
  return {
    provider: 'anthropic',
    async ask(question) {
      const response = await request(client, question).catch(translateError);
      return replyOf(response);
    },
  };
}

/**
 * The persona's chooser: the same question, with Anthropic's rate limit
 * (429 `rate_limit_error`) and overload (529 `overloaded_error`) -- the two
 * the credential gateway waits out for Anthropic (`provider-refusal.ts`) --
 * waited out until the persona route's deadline, less the time the service
 * keeps for the tries after the wait (`waitOutRateLimits`), by
 * Anthropic's `retry-after` when it sends one. A 429 that is the account's
 * spend limit is the answer at once, as the gateway forwards it: no wait
 * clears it. Nothing else is asked again.
 */
export function createAnthropicPersonaChooser(
  config: AnthropicMessagesConfig,
): PersonaChooser {
  const client = anthropicOf(config);
  return {
    ask: async (question) =>
      replyOf(
        await waitOutRateLimits<Anthropic.Message, ModelProviderError>(
          async () => {
            try {
              return {
                kind: 'answered',
                answer: await request(client, question),
              };
            } catch (error: unknown) {
              if (
                error instanceof Anthropic.APIError &&
                // The SDK types a status it has no class for as `any`.
                typeof error.status === 'number' &&
                WAITED_OUT_STATUSES.has(error.status) &&
                !spendLimitReached(error.error)
              )
                return {
                  kind: 'rate_limited',
                  refusal: errorOf(error),
                  // Typed `any` with the status; the SDK sets its `Headers`.
                  retryAfterMs:
                    error.headers instanceof Headers
                      ? retryAfterMs(error.headers, Date.now())
                      : undefined,
                };
              throw errorOf(error);
            }
          },
          {
            answerBy: question.answerBy,
            onRefusal: question.onRefusal,
            ...(question.signal ? { signal: question.signal } : {}),
          },
        ),
      ),
  };
}

/** Anthropic's rate limit and its overload. */
const WAITED_OUT_STATUSES: ReadonlySet<number> = new Set([429, 529]);

/** Anthropic's error body, as far as a spend limit is named in it. */
const spendLimitBodySchema = z.object({
  error: z.object({
    details: z.object({
      error_code: z.literal('enforced_spend_limit_reached'),
    }),
  }),
});

/**
 * Anthropic's spend limit: a 429 `rate_limit_error` whose
 * `error.details.error_code` is `enforced_spend_limit_reached`
 * (`agentrail/apps/credential-gateway/src/forwarding/provider-refusal.ts` reads it so
 * too), which only raising the limit clears.
 */
function spendLimitReached(body: unknown): boolean {
  return spendLimitBodySchema.safeParse(body).success;
}

function anthropicOf(config: AnthropicMessagesConfig): Anthropic {
  return new Anthropic({
    apiKey: config.apiKey,
    timeout: config.requestTimeoutMs,
    maxRetries: SDK_AUTOMATIC_RETRIES,
    ...(config.baseUrl ? { baseURL: config.baseUrl } : {}),
  });
}

/** One request, as it was answered or as the SDK threw. */
function request(client: Anthropic, question: ModelQuestion) {
  return client.messages.create(
    {
      model: question.model,
      max_tokens: question.maxTokens ?? MAX_TOKENS,
      thinking: { type: 'disabled' },
      system: question.system,
      messages: [{ role: 'user', content: question.user }],
      ...(question.answerSchema
        ? {
            output_config: {
              format: {
                type: 'json_schema',
                schema: question.answerSchema.schema,
              },
            },
          }
        : {}),
    },
    question.signal ? { signal: question.signal } : undefined,
  );
}

function replyOf(
  response: Anthropic.Message & { _request_id?: string | null },
): ModelReply {
  const answered = anthropicAnswered(response, response._request_id ?? null);
  const text = response.content.find((block) => block.type === 'text');
  // A refusal or a truncation arrives as a successful response with no
  // answer, billed all the same; asking again gives the same.
  if (
    response.stop_reason === 'refusal' ||
    response.stop_reason === 'max_tokens' ||
    !text
  )
    throw new ModelProviderError(
      'anthropic',
      false,
      noAnswer(response),
      answered.requestId,
      { answered },
    );
  return { text: text.text, ...answered };
}

/** Anthropic's answer, in the router's one error. */
function translateError(error: unknown): never {
  throw errorOf(error);
}

function errorOf(error: unknown): ModelProviderError {
  const failure = readAnthropicFailure(error);
  return new ModelProviderError(
    'anthropic',
    failure.retriable,
    failure.said,
    failure.requestId,
    {
      cause: failure.cause,
      ...(failure.status === null ? {} : { status: failure.status }),
      ...(failure.code === null ? {} : { code: failure.code }),
      ...(failure.accountRefusal === null
        ? {}
        : { accountRefusal: failure.accountRefusal }),
    },
  );
}
