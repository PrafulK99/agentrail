import type { ModelProvider } from './model-client.js';

/**
 * Ask Agentrail's model: one streamed reply at a time, and compacting a long
 * conversation into one block. The answer job and its service see this port
 * only; an adapter is the one file that speaks its provider's API.
 *
 * Conversations are stored in Anthropic's Messages shape, whichever provider
 * wrote them: `text`, `tool_use` and `tool_result` blocks, which every
 * adapter translates to and from its own API. A block only one provider can
 * read goes back to that provider unedited and is left out for any other:
 * Anthropic's thinking blocks (their signature is checked against the exact
 * history) and its signed compaction blocks, and the encrypted reasoning an
 * OpenAI model returns (`REASONING_BLOCK`). A provider without signed
 * compaction writes `SUMMARY_BLOCK` instead.
 *
 * A busy or dropped call is retried by the adapter before any of its reply
 * has arrived; a failure that is left throws `AnswerReplyError` or
 * `ConversationCompactionError`, with `retriable` saying whether asking again
 * could help.
 */

/** One stored block: a content block, a compaction or summary block, or a reply's usage. */
export type ModelBlock = Readonly<Record<string, unknown>>;

/**
 * An OpenAI model's reasoning item, kept with the provider and model that
 * wrote it (`{ type, provider, model, item }`): only that model can read its
 * encrypted content back.
 */
export const REASONING_BLOCK = 'reasoning';

/**
 * A compaction written as a summary (`{ type, text, provider, model }`) by a
 * provider that has no signed compaction block of its own.
 */
export const SUMMARY_BLOCK = 'summary';

/** A tool the model is offered: its input as JSON Schema. */
export interface ModelTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: {
    readonly type: 'object';
    readonly [field: string]: unknown;
  };
}

/**
 * One turn of the conversation, in Anthropic's shape. A compaction or summary
 * block, when the conversation has one, is the first message's first block.
 */
export interface ConversationMessage {
  readonly role: 'user' | 'assistant';
  readonly content: readonly ModelBlock[];
}

export interface CompactRequest {
  readonly maxTokens: number;
  /** How much the model thinks before it answers. */
  readonly effort: 'low' | 'medium' | 'high';
  readonly instructions: string;
  readonly tools: readonly ModelTool[];
  readonly messages: readonly ConversationMessage[];
}

export type ReplyRequest = CompactRequest;

/**
 * One call's token counts, in Anthropic's terms: `input_tokens` is the input
 * neither read from nor written to the cache. A provider that does not report
 * cache writes leaves them null.
 */
export type ReplyUsage = {
  readonly input_tokens: number;
  readonly output_tokens: number;
  readonly cache_read_input_tokens: number | null;
  readonly cache_creation_input_tokens: number | null;
};

export type Reply =
  | {
      readonly stopped: false;
      readonly content: readonly ModelBlock[];
      readonly stopReason: string;
      readonly usage: ReplyUsage;
    }
  | {
      /**
       * The stop signal ended the call: `content` is what had arrived, and
       * `usage` is null when the provider had not reported it.
       */
      readonly stopped: true;
      readonly content: readonly ModelBlock[];
      readonly stopReason: string | null;
      readonly usage: ReplyUsage | null;
    };

export interface AskAgentrailModel {
  /** The provider and its name for the model: what every reply is priced as. */
  readonly provider: ModelProvider;
  readonly model: string;
  /**
   * Streams one reply. Each piece of text goes to `onText` as it arrives;
   * aborting `signal` ends the call and returns what had arrived, stopped.
   */
  streamReply(
    request: ReplyRequest,
    options: {
      readonly onText: (piece: string) => Promise<void>;
      readonly signal: AbortSignal;
    },
  ): Promise<Reply>;
  /** The whole conversation summarised into one compaction or summary block. */
  compact(request: CompactRequest): Promise<ModelBlock>;
}

/**
 * The provider could not write a reply. `failure` is what it answered, its own
 * error type included; `providerRef` is its request id when it answered with
 * one.
 */
export class AnswerReplyError extends Error {
  override readonly name = 'AnswerReplyError';

  constructor(
    readonly provider: ModelProvider,
    readonly retriable: boolean,
    readonly failure: string,
    readonly providerRef: string | null,
    options?: ErrorOptions & {
      /** The provider's HTTP status, when it answered with one. */
      readonly status?: number;
    },
  ) {
    super(`Writing an Ask Agentrail reply failed: ${failure}`, options);
    this.status = options?.status ?? null;
  }

  /** Absent when the request did not complete or the answer was unusable. */
  readonly status: number | null;
}

/** The provider could not compact a conversation; the fields are as above. */
export class ConversationCompactionError extends Error {
  override readonly name = 'ConversationCompactionError';

  constructor(
    readonly provider: ModelProvider,
    readonly retriable: boolean,
    readonly failure: string,
    readonly providerRef: string | null,
    options?: ErrorOptions & {
      /** The provider's HTTP status, when it answered with one. */
      readonly status?: number;
    },
  ) {
    super(
      `Compacting an Ask Agentrail conversation failed: ${failure}`,
      options,
    );
    this.status = options?.status ?? null;
  }

  /** Absent when the request did not complete or the answer was unusable. */
  readonly status: number | null;
}
