import {
  accountRefusal,
  type AccountRefusal,
} from '@agentrail/simulation-tokens/provider-refusal';
import { z } from 'zod';

import {
  ModelProviderError,
  type AnsweredCall,
  type ModelClient,
  type ModelUsage,
} from '../../ports/model-client.js';

/**
 * Chat completions, with `fetch`, for every provider that speaks OpenAI's
 * API: OpenAI itself, and Azure OpenAI in Microsoft Foundry, whose v1 API is
 * the same request at the resource's own address with its own key header.
 * The request is the summary lab's: the instructions as the system message,
 * the question as the user message, and nothing else -- plus strict
 * structured output when a schema is asked for. No answer budget is sent:
 * for a reasoning model it would cap its reasoning too, and cut answers
 * short. Never retried here: the job that asks retries.
 */

export interface OpenAiChatConfig {
  readonly provider: 'openai' | 'azure';
  /**
   * Where `chat/completions` is, ending in `/`: OpenAI's
   * `https://api.openai.com/v1/`, or an Azure resource's
   * `https://<resource>.openai.azure.com/openai/v1/`.
   */
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly requestTimeoutMs: number;
}

/** OpenAI's own API, where the `openai` route goes. */
export const OPENAI_BASE_URL = 'https://api.openai.com/v1/';

/** How each provider is named in a failure, and how its key is sent. */
export const OPENAI_API_PROVIDERS = {
  openai: {
    label: 'OpenAI',
    auth: (key: string) => ({ authorization: `Bearer ${key}` }),
  },
  azure: {
    label: 'Azure OpenAI',
    auth: (key: string) => ({ 'api-key': key }),
  },
} as const;

/**
 * One choice: its message's text, or why there is none. Only what is read is
 * checked; the envelope's other fields (usage, ids, Azure's filter results)
 * are left out.
 */
const chatCompletionSchema = z.object({
  model: z.string(),
  usage: z
    .object({
      prompt_tokens: z.int(),
      completion_tokens: z.int(),
      prompt_tokens_details: z
        .object({ cached_tokens: z.int().optional() })
        .nullish(),
    })
    .optional(),
  choices: z.tuple([
    z.object({
      finish_reason: z.string().nullable(),
      message: z.object({
        content: z.string().nullable(),
        refusal: z.string().nullable().optional(),
      }),
    }),
  ]),
});

/**
 * The body a provider answers an error with. Only the type and the code are
 * read: the message can quote the request's own key ("Incorrect API key
 * provided: sk-…"), so it never reaches our message. Azure leaves the type
 * null on some errors (its content filter's).
 */
const errorBodySchema = z.object({
  error: z.object({
    type: z.string().nullable().optional(),
    code: z.string().nullable().optional(),
  }),
});

export function createOpenAiChatClient(config: OpenAiChatConfig): ModelClient {
  const { provider } = config;
  const { label } = OPENAI_API_PROVIDERS[provider];
  const fail = (
    retriable: boolean,
    failure: string,
    requestId: string | null,
    options?: ErrorOptions & {
      readonly status?: number;
      readonly answered?: AnsweredCall;
      readonly accountRefusal?: AccountRefusal;
    },
  ) => new ModelProviderError(provider, retriable, failure, requestId, options);

  return {
    provider,
    async ask(question) {
      const { body, requestId } = await send(
        config,
        label,
        fail,
        question.signal,
        {
          model: question.model,
          messages: [
            { role: 'system', content: question.system },
            { role: 'user', content: question.user },
          ],
          ...(question.answerSchema
            ? {
                response_format: {
                  type: 'json_schema',
                  json_schema: {
                    name: question.answerSchema.name,
                    schema: question.answerSchema.schema,
                    strict: true,
                  },
                },
              }
            : {}),
        },
      );
      const parsed = chatCompletionSchema.safeParse(body);
      if (!parsed.success)
        throw fail(
          false,
          `${label}'s answer did not have the expected shape`,
          requestId,
          { cause: parsed.error },
        );
      // A refusal, a filtered answer or a truncation arrives as a successful
      // response with no answer, or (cut off) part of one, billed all the
      // same; asking again gives the same.
      const [choice] = parsed.data.choices;
      const { usage } = parsed.data;
      const answered =
        usage === undefined
          ? undefined
          : {
              model: parsed.data.model,
              requestId,
              usage: openAiUsage(usage),
            };
      const unusable = (failure: string) =>
        fail(false, failure, requestId, answered ? { answered } : undefined);
      if (choice.message.refusal)
        throw unusable('the model declined to answer');
      if (choice.finish_reason === 'content_filter')
        throw unusable(`${label}'s content filter withheld the answer`);
      const text = choice.message.content?.trim();
      if (!text || choice.finish_reason === 'length')
        throw unusable(
          `no answer in the response (finish reason ${String(choice.finish_reason)})`,
        );
      return {
        text,
        model: parsed.data.model,
        requestId,
        ...(answered ? { usage: answered.usage } : {}),
      };
    },
  };
}

/**
 * Chat completions' usage in the one shape: its `prompt_tokens` counts the
 * cached prompt too, so the cached part is taken out of the fresh input.
 * OpenAI and Azure bill no cache write.
 */
function openAiUsage(
  usage: NonNullable<z.infer<typeof chatCompletionSchema>['usage']>,
): ModelUsage {
  const cached = usage.prompt_tokens_details?.cached_tokens ?? 0;
  return {
    inputTokens: usage.prompt_tokens - cached,
    outputTokens: usage.completion_tokens,
    cacheReadTokens: cached,
    cacheWriteTokens: 0,
  };
}

/** The provider's request id: OpenAI's header, or Azure's gateway's. */
export function requestIdOf(response: Response | undefined): string | null {
  return (
    response?.headers.get('x-request-id') ??
    response?.headers.get('apim-request-id') ??
    null
  );
}

/**
 * Only the request is guarded: every way it can fail -- DNS, reset, TLS, the
 * timeout -- says nothing about the question and is worth asking again.
 */
async function send(
  config: OpenAiChatConfig,
  label: string,
  fail: (
    retriable: boolean,
    failure: string,
    requestId: string | null,
    options?: ErrorOptions & {
      readonly status?: number;
      readonly accountRefusal?: AccountRefusal;
    },
  ) => ModelProviderError,
  /** The asker's own end, beside the client's timeout: either one ends the call. */
  abort: AbortSignal | undefined,
  payload: unknown,
): Promise<{ body: unknown; requestId: string | null }> {
  let response: Response | undefined;
  let text: string;
  try {
    response = await fetch(new URL('chat/completions', config.baseUrl), {
      method: 'POST',
      headers: {
        ...OPENAI_API_PROVIDERS[config.provider].auth(config.apiKey),
        'content-type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: abort
        ? AbortSignal.any([abort, AbortSignal.timeout(config.requestTimeoutMs)])
        : AbortSignal.timeout(config.requestTimeoutMs),
    });
    text = await response.text();
  } catch (error) {
    // Headers that arrived before the body failed still name the request.
    throw fail(
      true,
      `the request to ${label} did not complete`,
      requestIdOf(response),
      { cause: error },
    );
  }
  const requestId = requestIdOf(response);
  // The parse error quotes the start of the provider's text, which never
  // reaches a log: it is dropped, as the Parallel adapter drops it.
  const parsed = readJson(text);
  if (!response.ok) {
    // 429 and 5xx are the provider busy or broken, worth asking again; any
    // other status describes this request -- Azure's content filter refusing
    // the question is a 400 -- which would fail the same way.
    const retriable = response.status === 429 || response.status >= 500;
    // An exhausted quota (`insufficient_quota`) is the account's, by the
    // rule the credential gateway shares; only its type and code are read.
    const named = errorBodySchema.safeParse(
      parsed.json ? parsed.body : undefined,
    );
    const refused = accountRefusal({
      provider: config.provider,
      status: response.status,
      error: named.success ? named.data.error : undefined,
    });
    throw fail(
      retriable,
      refusalOf(label, response.status, parsed),
      requestId,
      {
        status: response.status,
        ...(refused === undefined ? {} : { accountRefusal: refused }),
      },
    );
  }
  if (!parsed.json)
    throw fail(
      false,
      `${label} answered with something other than JSON`,
      requestId,
    );
  return { body: parsed.body, requestId };
}

/**
 * What the provider said with a failing status: its error type and code
 * ("OpenAI answered 401 invalid_request_error invalid_api_key", "Azure
 * OpenAI answered 400 content_filter"), or the status alone when the body is
 * not OpenAI's error shape.
 */
export function refusalOf(
  label: string,
  status: number,
  parsed: ParsedText,
): string {
  const refusal = errorBodySchema.safeParse(
    parsed.json ? parsed.body : undefined,
  );
  if (!refusal.success) return `${label} answered HTTP ${String(status)}`;
  const said = [refusal.data.error.type, refusal.data.error.code].filter(
    (part): part is string => typeof part === 'string' && part !== '',
  );
  return said.length === 0
    ? `${label} answered HTTP ${String(status)}`
    : `${label} answered ${String(status)} ${said.join(' ')}`;
}

export type ParsedText =
  { readonly json: true; readonly body: unknown } | { readonly json: false };

export function readJson(text: string): ParsedText {
  try {
    return { json: true, body: JSON.parse(text) as unknown };
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return { json: false };
  }
}
