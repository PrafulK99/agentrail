import { setTimeout as sleep } from 'node:timers/promises';

import { z } from 'zod';

import { InvariantViolationError } from '../../errors/index.js';
import {
  AnswerReplyError,
  type AskAgentrailModel,
  ConversationCompactionError,
  type ConversationMessage,
  type ModelBlock,
  REASONING_BLOCK,
  type Reply,
  type ReplyRequest,
  type ReplyUsage,
  SUMMARY_BLOCK,
} from '../../ports/ask-agentrail-model.js';
import {
  compactionText,
  reasoningFor,
  summaryBlockText,
} from './ask-agentrail-blocks.js';
import {
  OPENAI_API_PROVIDERS,
  readJson,
  refusalOf,
  requestIdOf,
} from './openai-chat.js';

/**
 * Ask Agentrail through OpenAI's Responses API, with `fetch`: OpenAI itself,
 * or Azure OpenAI in Microsoft Foundry at the resource's v1 address. Nothing
 * is stored at the provider (`store: false`): the conversation is sent whole
 * each call, and the model's reasoning comes back encrypted so the next call
 * of the same answer can read it again, as Anthropic's signed thinking does.
 *
 * The answer budget is the caller's and caps the model's reasoning too.
 * Anthropic's compaction has no counterpart here, so compacting asks the
 * model for a summary (`SUMMARY_BLOCK`).
 */

export interface AskAgentrailResponsesConfig {
  readonly provider: 'openai' | 'azure';
  /** OpenAI's model id, or the Azure deployment's name. */
  readonly model: string;
  /**
   * Where `responses` is, ending in `/`: OpenAI's `https://api.openai.com/v1/`,
   * or an Azure resource's `https://<resource>.openai.azure.com/openai/v1/`.
   */
  readonly baseUrl: string;
  readonly apiKey: string;
}

/**
 * Busy or dropped calls are tried again here, before any of the reply has
 * arrived, as the Anthropic SDK does: the job does not retry a model step,
 * which would stream again an answer the person is already watching.
 */
const AUTOMATIC_RETRIES = 2;
const FIRST_RETRY_MS = 500;
/** Bounds a whole call, retries included, as the Anthropic adapter does. */
const MODEL_CALL_TIMEOUT_MS = 120_000;

/** What the model is asked, after the conversation, for a summary. */
export const SUMMARY_REQUEST =
  'Summarise this conversation so it can continue without the earlier messages. Keep what the person asked and wants, every number, name, link and id that was found, each change that was made or rejected and why, and anything still open. Write plain text with no preamble.';

type Fail = (
  retriable: boolean,
  failure: string,
  requestId: string | null,
  options?: ErrorOptions & { readonly status?: number },
) => Error;

export function createAskAgentrailResponsesModel(
  config: AskAgentrailResponsesConfig,
): AskAgentrailModel {
  const { provider, model } = config;
  const { label } = OPENAI_API_PROVIDERS[provider];
  const replyFailed: Fail = (retriable, failure, requestId, options) =>
    new AnswerReplyError(provider, retriable, failure, requestId, options);
  const compactionFailed: Fail = (retriable, failure, requestId, options) =>
    new ConversationCompactionError(
      provider,
      retriable,
      failure,
      requestId,
      options,
    );
  const tookTooLong = `the call took longer than ${String(MODEL_CALL_TIMEOUT_MS / 1000)} seconds`;

  return {
    provider,
    model,

    async streamReply(request, { onText, signal }) {
      const timeout = AbortSignal.timeout(MODEL_CALL_TIMEOUT_MS);
      // Ends the call when reading stops early (a failed write of the text,
      // a refused event), so the provider stops writing a reply nobody reads.
      const done = new AbortController();
      const abort = AbortSignal.any([signal, timeout, done.signal]);
      const pieces = new Map<string, string>();
      let requestId: string | null = null;
      try {
        const opened = await open(
          config,
          label,
          responsesBody(config, request, true),
          abort,
          replyFailed,
        );
        requestId = opened.requestId;
        const body = opened.response.body;
        if (!body)
          throw replyFailed(true, `${label} sent no reply body`, requestId);
        for await (const event of serverSentEvents(
          body,
          label,
          requestId,
          replyFailed,
        )) {
          switch (event.type) {
            case 'response.output_text.delta': {
              const delta = ownEvent(
                textDeltaSchema,
                event,
                label,
                requestId,
                replyFailed,
              );
              pieces.set(
                delta.item_id,
                (pieces.get(delta.item_id) ?? '') + delta.delta,
              );
              await onText(delta.delta);
              break;
            }
            // The last event of a reply: what follows it (a reset, a
            // connection left open) cannot change the reply, so reading
            // stops here and `finally` closes the call.
            case 'response.completed':
            case 'response.incomplete':
              return replyOf(
                config,
                ownEvent(
                  finishedEventSchema,
                  event,
                  label,
                  requestId,
                  replyFailed,
                ).response,
                label,
                requestId,
              );
            case 'response.failed':
            case 'error':
              throw failureOf(event, label, requestId, replyFailed);
          }
        }
        throw replyFailed(
          true,
          `the stream from ${label} ended before the reply did`,
          requestId,
        );
      } catch (error) {
        // An abort surfaces from fetch, the stream or a retry's wait; the
        // person's Stop keeps what arrived, the timeout fails the call.
        if (signal.aborted) return stoppedWith(pieces);
        if (timeout.aborted)
          throw replyFailed(true, tookTooLong, requestId, { cause: error });
        throw error;
      } finally {
        done.abort();
      }
    },

    async compact(request) {
      const timeout = AbortSignal.timeout(MODEL_CALL_TIMEOUT_MS);
      const summaryRequest: ReplyRequest = {
        ...request,
        messages: [
          ...request.messages,
          { role: 'user', content: [{ type: 'text', text: SUMMARY_REQUEST }] },
        ],
      };
      let requestId: string | null = null;
      let text: string;
      try {
        const opened = await open(
          config,
          label,
          {
            ...responsesBody(config, summaryRequest, false),
            tool_choice: 'none',
          },
          timeout,
          compactionFailed,
        );
        requestId = opened.requestId;
        text = await bodyOf(opened.response, label, compactionFailed);
      } catch (error) {
        if (timeout.aborted)
          throw compactionFailed(true, tookTooLong, requestId, {
            cause: error,
          });
        throw error;
      }
      const parsed = readJson(text);
      if (!parsed.json)
        throw compactionFailed(
          false,
          `${label} answered with something other than JSON`,
          requestId,
        );
      const response = finishedResponseSchema.safeParse(parsed.body);
      if (!response.success)
        throw compactionFailed(
          false,
          `${label}'s answer did not have the expected shape`,
          requestId,
          { cause: response.error },
        );
      // A summary cut off by its budget or the content filter would stand for
      // the whole conversation with its end missing; asking again gives the
      // same.
      if (response.data.status === 'incomplete')
        throw compactionFailed(
          false,
          `${label} cut the summary short (${response.data.incomplete_details?.reason ?? 'incomplete'})`,
          requestId,
        );
      const summary = response.data.output
        .flatMap((item) =>
          item.type === 'message'
            ? item.content.flatMap((part) =>
                part.type === 'output_text' ? [part.text] : [],
              )
            : [],
        )
        .join('')
        .trim();
      // An empty summary sent back would stand for the whole conversation
      // with nothing in it.
      if (summary === '')
        throw compactionFailed(
          true,
          `${label} returned no summary (status ${response.data.status})`,
          requestId,
        );
      return { type: SUMMARY_BLOCK, text: summary, provider, model };
    },
  };
}

/** One call's request body. */
export function responsesBody(
  config: Pick<AskAgentrailResponsesConfig, 'provider' | 'model'>,
  request: ReplyRequest,
  stream: boolean,
): Readonly<Record<string, unknown>> {
  return {
    model: config.model,
    instructions: request.instructions,
    input: responsesInputOf(request.messages, config),
    tools: request.tools.map((tool) => ({
      type: 'function',
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
      strict: false,
    })),
    reasoning: { effort: request.effort },
    max_output_tokens: request.maxTokens,
    store: false,
    include: ['reasoning.encrypted_content'],
    stream,
  };
}

const toolUseSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  input: z.record(z.string(), z.unknown()),
});

const toolResultSchema = z.looseObject({
  tool_use_id: z.string(),
  content: z.union([
    z.string(),
    z.array(z.looseObject({ type: z.literal('text'), text: z.string() })),
  ]),
  is_error: z.boolean().optional(),
});

const textSchema = z.looseObject({ text: z.string() });

/**
 * The stored conversation as the Responses API reads it, in order: text as
 * each role's message, a call and its result by the call's id, this model's
 * own reasoning as it returned it, and a summary or Anthropic's compaction as
 * text. Anthropic's thinking and another model's reasoning are left out:
 * neither can be read here.
 */
export function responsesInputOf(
  messages: readonly ConversationMessage[],
  config: Pick<AskAgentrailResponsesConfig, 'provider' | 'model'>,
): Readonly<Record<string, unknown>>[] {
  return messages.flatMap((message) =>
    message.content.flatMap((block): Readonly<Record<string, unknown>>[] => {
      switch (block.type) {
        case 'text':
          return [
            { role: message.role, content: textSchema.parse(block).text },
          ];
        case 'tool_use': {
          const call = toolUseSchema.parse(block);
          return [
            {
              type: 'function_call',
              call_id: call.id,
              name: call.name,
              arguments: JSON.stringify(call.input),
            },
          ];
        }
        case 'tool_result': {
          const result = toolResultSchema.parse(block);
          const output =
            typeof result.content === 'string'
              ? result.content
              : result.content.map((part) => part.text).join('\n');
          return [
            {
              type: 'function_call_output',
              call_id: result.tool_use_id,
              output: result.is_error === true ? `Error: ${output}` : output,
            },
          ];
        }
        case REASONING_BLOCK: {
          const item = reasoningFor(block, config.provider, config.model);
          return item ? [item] : [];
        }
        case SUMMARY_BLOCK:
          return [{ role: 'user', content: summaryBlockText(block) }];
        case 'compaction':
          return [{ role: 'user', content: compactionText(block) }];
        case 'thinking':
        case 'redacted_thinking':
          return [];
        default:
          throw new InvariantViolationError(
            `a stored ${String(block.type)} block has no form the Responses API reads`,
          );
      }
    }),
  );
}

/**
 * Sends the call, trying a busy or unreachable provider again before any of
 * its reply has arrived. 429 and 5xx are the provider busy or broken; any
 * other status describes this request and would fail the same way.
 */
async function open(
  config: AskAgentrailResponsesConfig,
  label: string,
  body: unknown,
  signal: AbortSignal,
  fail: Fail,
  attempt = 0,
): Promise<{ response: Response; requestId: string | null }> {
  const canRetry = attempt < AUTOMATIC_RETRIES;
  const backoff = FIRST_RETRY_MS * 2 ** attempt;
  const again = async (wait: number) => {
    await sleep(withJitter(wait), undefined, { signal });
    return open(config, label, body, signal, fail, attempt + 1);
  };
  let response: Response;
  try {
    response = await fetch(new URL('responses', config.baseUrl), {
      method: 'POST',
      headers: {
        ...OPENAI_API_PROVIDERS[config.provider].auth(config.apiKey),
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (signal.aborted) throw error;
    if (canRetry) return again(backoff);
    throw fail(true, `the request to ${label} did not complete`, null, {
      cause: error,
    });
  }
  if (response.ok) return { response, requestId: requestIdOf(response) };
  let text: string;
  try {
    text = await bodyOf(response, label, fail);
  } catch (error) {
    if (signal.aborted) throw error;
    if (canRetry) return again(backoff);
    throw error;
  }
  const retriable = response.status === 429 || response.status >= 500;
  if (retriable && canRetry) return again(retryAfterMs(response) ?? backoff);
  throw fail(
    retriable,
    refusalOf(label, response.status, readJson(text)),
    requestIdOf(response),
    { status: response.status },
  );
}

/**
 * A wait with up to half of it again added at random, so answers the
 * provider throttled together do not all ask again together. It only adds:
 * a wait the provider asked for is never cut short.
 */
function withJitter(ms: number): number {
  return ms + Math.random() * ms * 0.5;
}

/** How long the provider asked to be left, from `retry-after` in seconds. */
function retryAfterMs(response: Response): number | undefined {
  const seconds = Number(response.headers.get('retry-after'));
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined;
}

const eventSchema = z.looseObject({ type: z.string() });

/** Each event of the stream, by its `data:` lines. */
async function* serverSentEvents(
  body: ReadableStream<Uint8Array>,
  label: string,
  requestId: string | null,
  fail: Fail,
): AsyncGenerator<z.output<typeof eventSchema>> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    // A Stop or the timeout surfaces here too; the caller tells them apart.
    // Sequential: each read continues the one before.
    // eslint-disable-next-line no-await-in-loop
    const read = await reader.read().catch((error: unknown) => {
      throw fail(true, `the stream from ${label} broke off`, requestId, {
        cause: error,
      });
    });
    // Normalised after joining, so a CRLF split between reads still ends
    // its event.
    buffer = (
      buffer + decoder.decode(read.value, { stream: !read.done })
    ).replaceAll('\r\n', '\n');
    const blocks = buffer.split('\n\n');
    buffer = read.done ? '' : (blocks.pop() ?? '');
    for (const block of blocks) {
      const data = block
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice('data:'.length).replace(/^ /, ''))
        .join('\n');
      if (data === '' || data === '[DONE]') continue;
      const parsed = readJson(data);
      const event = parsed.json ? eventSchema.safeParse(parsed.body) : null;
      if (!event?.success)
        throw fail(
          false,
          `${label} streamed an event that is not one of its own`,
          requestId,
        );
      yield event.data;
    }
    if (read.done) return;
  }
}

/**
 * A response's whole body. Every way reading it can fail -- a reset, the
 * connection cut mid-body -- says nothing about the request and is worth
 * asking again; the headers that arrived still name the request.
 */
async function bodyOf(
  response: Response,
  label: string,
  fail: Fail,
): Promise<string> {
  try {
    return await response.text();
  } catch (error) {
    throw fail(
      true,
      `the answer from ${label} did not complete`,
      requestIdOf(response),
      { cause: error },
    );
  }
}

/** A streamed event of a kind the adapter reads, in the shape it reads. */
function ownEvent<Schema extends z.ZodType>(
  schema: Schema,
  event: z.output<typeof eventSchema>,
  label: string,
  requestId: string | null,
  fail: Fail,
): z.output<Schema> {
  const parsed = schema.safeParse(event);
  if (!parsed.success)
    throw fail(
      false,
      `${label} streamed an event that is not one of its own`,
      requestId,
      { cause: parsed.error },
    );
  return parsed.data;
}

const textDeltaSchema = z.looseObject({
  item_id: z.string(),
  delta: z.string(),
});

const outputItemSchema = z.discriminatedUnion('type', [
  z.looseObject({
    type: z.literal('message'),
    content: z.array(
      z.discriminatedUnion('type', [
        z.looseObject({ type: z.literal('output_text'), text: z.string() }),
        z.looseObject({ type: z.literal('refusal'), refusal: z.string() }),
      ]),
    ),
  }),
  z.looseObject({
    type: z.literal('function_call'),
    call_id: z.string(),
    name: z.string(),
    arguments: z.string(),
  }),
  z.looseObject({ type: z.literal('reasoning') }),
]);

const finishedResponseSchema = z.looseObject({
  status: z.enum(['completed', 'incomplete']),
  incomplete_details: z.looseObject({ reason: z.string() }).nullish(),
  output: z.array(outputItemSchema),
  usage: z.looseObject({
    input_tokens: z.number(),
    input_tokens_details: z
      .looseObject({ cached_tokens: z.number() })
      .nullish(),
    output_tokens: z.number(),
  }),
});

const finishedEventSchema = z.looseObject({ response: z.unknown() });

const failureSchema = z.looseObject({
  code: z.string().nullish(),
  response: z
    .looseObject({
      error: z.looseObject({ code: z.string().nullish() }).nullish(),
    })
    .nullish(),
});

/** Codes for a provider busy or broken, which asking again can get past. */
const RETRIABLE_CODES: ReadonlySet<string> = new Set([
  'server_error',
  'rate_limit_exceeded',
  'server_is_overloaded',
]);

/**
 * A failure reported inside the stream, named by its code only: the message
 * can quote the request.
 */
function failureOf(
  event: z.output<typeof eventSchema>,
  label: string,
  requestId: string | null,
  fail: Fail,
): Error {
  const parsed = failureSchema.safeParse(event);
  const code = parsed.success
    ? (parsed.data.response?.error?.code ?? parsed.data.code ?? null)
    : null;
  return fail(
    code !== null && RETRIABLE_CODES.has(code),
    code === null
      ? `${label} failed the reply`
      : `${label} failed the reply: ${code}`,
    requestId,
  );
}

/**
 * The finished response as stored blocks: text, each call of a complete
 * reply as a `tool_use`, and each reasoning item with the model that wrote it. Its stop reason in
 * Anthropic's words, which the answer job reads: `tool_use` while it called a
 * tool, `max_tokens` when the budget ran out, `refusal` for a refusal or the
 * content filter, `end_turn` otherwise.
 */
function replyOf(
  config: Pick<AskAgentrailResponsesConfig, 'provider' | 'model'>,
  final: unknown,
  label: string,
  requestId: string | null,
): Reply {
  const parsed = finishedResponseSchema.safeParse(final);
  if (!parsed.success)
    throw new AnswerReplyError(
      config.provider,
      false,
      `${label}'s reply did not have the expected shape`,
      requestId,
      { cause: parsed.error },
    );
  const response = parsed.data;
  let refused = false;
  const content = response.output.flatMap((item): ModelBlock[] => {
    switch (item.type) {
      case 'message':
        return item.content.map((part) => {
          if (part.type === 'output_text')
            return { type: 'text', text: part.text };
          refused = true;
          return { type: 'text', text: part.refusal };
        });
      case 'function_call':
        // An incomplete reply's calls never run (the answer ends on its
        // stop reason), and the budget can cut one off inside its JSON.
        if (response.status === 'incomplete') return [];
        return [
          {
            type: 'tool_use',
            id: item.call_id,
            name: item.name,
            input: callInput(
              item.name,
              item.arguments,
              config,
              label,
              requestId,
            ),
          },
        ];
      case 'reasoning':
        return [
          {
            type: REASONING_BLOCK,
            provider: config.provider,
            model: config.model,
            item: { ...item },
          },
        ];
    }
  });
  return {
    stopped: false,
    content,
    stopReason: stopReasonOf(response, content, refused),
    usage: usageOf(response.usage),
  };
}

function stopReasonOf(
  response: z.output<typeof finishedResponseSchema>,
  content: readonly ModelBlock[],
  refused: boolean,
): string {
  if (response.status === 'incomplete') {
    const reason = response.incomplete_details?.reason;
    if (reason === 'max_output_tokens') return 'max_tokens';
    if (reason === 'content_filter') return 'refusal';
    return reason ?? 'incomplete';
  }
  if (refused) return 'refusal';
  return content.some((block) => block.type === 'tool_use')
    ? 'tool_use'
    : 'end_turn';
}

/** A call's arguments, which the API sends as JSON text, as the object they hold. */
function callInput(
  name: string,
  text: string,
  config: Pick<AskAgentrailResponsesConfig, 'provider'>,
  label: string,
  requestId: string | null,
): Record<string, unknown> {
  const parsed = readJson(text);
  const input = parsed.json
    ? z.record(z.string(), z.unknown()).safeParse(parsed.body)
    : null;
  if (!input?.success)
    throw new AnswerReplyError(
      config.provider,
      true,
      `${label}'s call to ${name} had arguments that are not a JSON object`,
      requestId,
    );
  return input.data;
}

/**
 * The provider's counts in Anthropic's terms: its input includes what was
 * read from the cache, which is split out; cache writes are not reported, and
 * not charged, so they are null.
 */
function usageOf(
  usage: z.output<typeof finishedResponseSchema>['usage'],
): ReplyUsage {
  const cached = usage.input_tokens_details?.cached_tokens ?? 0;
  return {
    input_tokens: usage.input_tokens - cached,
    output_tokens: usage.output_tokens,
    cache_read_input_tokens: cached,
    cache_creation_input_tokens: null,
  };
}

/** What the person read of a stopped reply: its text so far, nothing else. */
function stoppedWith(pieces: ReadonlyMap<string, string>): Reply {
  return {
    stopped: true,
    content: [...pieces.values()].map((text) => ({ type: 'text', text })),
    stopReason: null,
    usage: null,
  };
}
