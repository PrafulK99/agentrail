import Anthropic from '@anthropic-ai/sdk';
import type {
  BetaMessage,
  BetaContentBlockParam,
  MessageCreateParamsStreaming,
} from '@anthropic-ai/sdk/resources/beta/messages/messages';

import {
  AnswerReplyError,
  type AskAgentrailModel,
  ConversationCompactionError,
  type ConversationMessage,
  type ModelBlock,
  REASONING_BLOCK,
  type ReplyRequest,
  SUMMARY_BLOCK,
} from '../../ports/ask-agentrail-model.js';
import { summaryBlockText } from '../models/ask-agentrail-blocks.js';
import { readAnthropicFailure } from './anthropic-errors.js';

/**
 * Claude answers Ask Agentrail through the official SDK's beta messages,
 * because compaction blocks exist only in its beta types. Adaptive thinking;
 * the request-level cache marker reads the instructions, the tools and the
 * earlier turns from the cache. The model and the output cap are the caller's.
 */

/**
 * Unlike the other adapters (0, because Inngest retries their whole call), the
 * SDK retries here: a retried step would stream again an answer the person is
 * already watching.
 */
const SDK_AUTOMATIC_RETRIES = 2;
/** Bounds a whole call, retries included; the slowest whole answer measured took 38 s. */
const MODEL_CALL_TIMEOUT_MS = 120_000;
const COMPACTION_BETA = 'compact-2026-09-04';

export interface AskAgentrailAnthropicConfig {
  /** Anthropic's model id. */
  readonly model: string;
  readonly apiKey: string;
  /** Overridden only to replay a captured response; unset in every real use. */
  readonly baseUrl?: string;
}

export function createAskAgentrailModel(
  config: AskAgentrailAnthropicConfig,
): AskAgentrailModel {
  const client = new Anthropic({
    apiKey: config.apiKey,
    maxRetries: SDK_AUTOMATIC_RETRIES,
    ...(config.baseUrl ? { baseURL: config.baseUrl } : {}),
  });

  const { model } = config;

  return {
    provider: 'anthropic',
    model,
    async streamReply(request, { onText, signal }) {
      const timeout = AbortSignal.timeout(MODEL_CALL_TIMEOUT_MS);
      const stream = client.beta.messages.stream(paramsOf(model, request), {
        signal: AbortSignal.any([signal, timeout]),
      });
      try {
        for await (const event of stream) {
          if (
            event.type === 'content_block_delta' &&
            event.delta.type === 'text_delta'
          )
            await onText(event.delta.text);
        }
        const message = await stream.finalMessage();
        if (message.stop_reason === null)
          throw new AnswerReplyError(
            'anthropic',
            false,
            'the reply ended without a stop reason',
            stream.request_id ?? null,
          );
        return {
          stopped: false,
          content: blocksOf(message),
          stopReason: message.stop_reason,
          usage: message.usage,
        };
      } catch (error) {
        // An abort is an `APIError` too, so it is read before the translator,
        // which would call the person's Stop a provider failure.
        if (error instanceof Anthropic.APIUserAbortError) {
          if (signal.aborted) {
            const partial = stream.currentMessage;
            return partial
              ? {
                  stopped: true,
                  content: blocksOf(partial),
                  stopReason: partial.stop_reason,
                  usage: partial.usage,
                }
              : { stopped: true, content: [], stopReason: null, usage: null };
          }
          throw new AnswerReplyError(
            'anthropic',
            true,
            `the call took longer than ${String(MODEL_CALL_TIMEOUT_MS / 1000)} seconds`,
            stream.request_id ?? null,
            { cause: error },
          );
        }
        const failure = readAnthropicFailure(error);
        throw new AnswerReplyError(
          'anthropic',
          failure.retriable,
          failure.said,
          failure.requestId,
          {
            cause: failure.cause,
            ...(failure.status === null ? {} : { status: failure.status }),
          },
        );
      }
    },

    async compact(request) {
      const stream = client.beta.messages.stream(
        { ...paramsOf(model, request), compaction: { type: 'summarize' } },
        { signal: AbortSignal.timeout(MODEL_CALL_TIMEOUT_MS) },
      );
      let message: BetaMessage;
      try {
        message = await stream.finalMessage();
      } catch (error) {
        if (error instanceof Anthropic.APIUserAbortError)
          throw new ConversationCompactionError(
            'anthropic',
            true,
            `the call took longer than ${String(MODEL_CALL_TIMEOUT_MS / 1000)} seconds`,
            stream.request_id ?? null,
            { cause: error },
          );
        const failure = readAnthropicFailure(error);
        throw new ConversationCompactionError(
          'anthropic',
          failure.retriable,
          failure.said,
          failure.requestId,
          {
            cause: failure.cause,
            ...(failure.status === null ? {} : { status: failure.status }),
          },
        );
      }
      const block = message.content.find(
        (candidate) => candidate.type === 'compaction',
      );
      if (!block)
        throw new ConversationCompactionError(
          'anthropic',
          false,
          `no compaction block in the response (stop reason ${String(message.stop_reason)})`,
          stream.request_id ?? null,
        );
      // A block without content is a summary Anthropic failed to write; sent
      // back, it would stand for the whole conversation with nothing in it.
      if (block.content === null)
        throw new ConversationCompactionError(
          'anthropic',
          true,
          'Anthropic returned a compaction block without a summary',
          stream.request_id ?? null,
        );
      return { ...block };
    },
  };
}

function paramsOf(
  model: string,
  request: ReplyRequest,
): MessageCreateParamsStreaming {
  return {
    model,
    max_tokens: request.maxTokens,
    betas: [COMPACTION_BETA],
    thinking: { type: 'adaptive' },
    output_config: { effort: request.effort },
    cache_control: { type: 'ephemeral' },
    system: request.instructions,
    tools: request.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.inputSchema,
    })),
    messages: anthropicMessagesOf(request.messages),
    stream: true,
  };
}

/**
 * The stored conversation as Anthropic reads it. Its own blocks go back as
 * it returned them (only their type was widened to keep the SDK out of the
 * port); another provider's reasoning is left out, and a summary another
 * provider wrote in place of a compaction is read as text.
 */
export function anthropicMessagesOf(
  messages: readonly ConversationMessage[],
): MessageCreateParamsStreaming['messages'] {
  return messages.flatMap((message) => {
    const content = message.content.flatMap((block): ModelBlock[] => {
      if (block.type === REASONING_BLOCK) return [];
      if (block.type === SUMMARY_BLOCK)
        return [{ type: 'text', text: summaryBlockText(block) }];
      return [block];
    });
    return content.length === 0
      ? []
      : [
          {
            role: message.role,
            content: content as unknown as BetaContentBlockParam[],
          },
        ];
  });
}

/** Each block as Anthropic returned it, field for field. */
function blocksOf(message: BetaMessage): ModelBlock[] {
  return message.content.map((block) => ({ ...block }));
}
