import { z } from 'zod';

/**
 * A provider's answer whose usage could not be read. The answer itself is
 * forwarded untouched; this is kept beside the call and logged, so a call
 * with no usage says why.
 */
export class UnreadableUsageError extends Error {
  override readonly name = 'UnreadableUsageError';
}

/**
 * What one provider answer spent, read from the providers' own events.
 *
 * Every token is counted once. Anthropic's `input_tokens` already leaves the
 * cache out; OpenAI's includes both what was read from the cache and what was
 * written to it, and Gemini's what was read from it, so those are taken back
 * out of the input here.
 *
 * Reasoning tokens are a part of the output, never added to it: Anthropic and
 * OpenAI count the model's thinking inside `output_tokens` and say how much
 * of it was thinking beside it. Gemini counts its thoughts apart from the
 * answer, so here they are added to the output, and said beside it.
 */
export interface CallUsage {
  /** The model the provider says served the call, which is not always the run's. */
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  /**
   * How many of `outputTokens` were the model's reasoning, or null when the
   * provider did not say.
   */
  readonly reasoningTokens: number | null;
}

const count = z.number().int().nonnegative();

/**
 * Anthropic sends the usage in `message_start`, and again in every
 * `message_delta`, where it is cumulative -- so the last one seen is the
 * call's. A delta may leave the input fields out; the start's then stand. An
 * answer that used no cache may say nothing about the cache. How much of the
 * output was thinking is only in a delta (measured: `message_start` has no
 * `output_tokens_details`), so it is the last delta's.
 */
const anthropicMessageStart = z.object({
  type: z.literal('message_start'),
  message: z.object({
    model: z.string().min(1),
    usage: z.object({
      input_tokens: count,
      output_tokens: count,
      cache_read_input_tokens: count.optional(),
      cache_creation_input_tokens: count.optional(),
    }),
  }),
});

const anthropicMessageDelta = z.object({
  type: z.literal('message_delta'),
  usage: z.object({
    input_tokens: count.optional(),
    output_tokens: count,
    cache_read_input_tokens: count.optional(),
    cache_creation_input_tokens: count.optional(),
    output_tokens_details: z.object({ thinking_tokens: count }).optional(),
  }),
});

/** OpenAI sends it once, when the response ends. */
const openAiResponseEnded = z.object({
  type: z.enum(['response.completed', 'response.incomplete']),
  response: z.object({
    model: z.string().min(1),
    usage: z.object({
      input_tokens: count,
      output_tokens: count,
      input_tokens_details: z.object({
        cached_tokens: count,
        // Only a model that charges for writing the cache reports it.
        cache_write_tokens: count.optional(),
      }),
      output_tokens_details: z.object({ reasoning_tokens: count }).optional(),
    }),
  }),
});

/**
 * Gemini's streamed chunks have no `type`: each carries `usageMetadata`, the
 * call's usage so far, so the last one seen is the call's. Its prompt count
 * includes what was read from the cache, and its thoughts are counted beside
 * the candidates rather than inside them (Gemini API reference,
 * `UsageMetadata`). A count that is zero may be left out.
 */
const geminiChunk = z.object({
  modelVersion: z.string().min(1),
  usageMetadata: z.object({
    promptTokenCount: count,
    cachedContentTokenCount: count.optional(),
    candidatesTokenCount: count.optional(),
    toolUsePromptTokenCount: count.optional(),
    thoughtsTokenCount: count.optional(),
  }),
});

const USAGE_EVENT_TYPES = [
  'message_start',
  'message_delta',
  'response.completed',
  'response.incomplete',
] as const;

/**
 * Whether an event's text might carry usage, so the many that cannot -- a
 * delta of text, a tool argument -- are not parsed at all. A text that merely
 * mentions one of these names is parsed and then passed over by its type.
 */
export function mayCarryUsage(text: string): boolean {
  return (
    USAGE_EVENT_TYPES.some((type) => text.includes(`"${type}"`)) ||
    text.includes('"usageMetadata"')
  );
}

/**
 * What one answer has spent so far, after one more of its events.
 *
 * Throws when an event is not the shape its type promises, or when an
 * answer's events arrive out of their order: a provider that changed its
 * format is a fault to see, never a call that cost nothing.
 */
export function usageAfter(
  event: unknown,
  before: CallUsage | undefined,
): CallUsage | undefined {
  if (typeof event === 'object' && event !== null && 'usageMetadata' in event) {
    const { modelVersion, usageMetadata: usage } = geminiChunk.parse(event);
    const cacheRead = usage.cachedContentTokenCount ?? 0;
    const thoughts = usage.thoughtsTokenCount;
    return {
      model: modelVersion,
      inputTokens:
        usage.promptTokenCount +
        (usage.toolUsePromptTokenCount ?? 0) -
        cacheRead,
      outputTokens: (usage.candidatesTokenCount ?? 0) + (thoughts ?? 0),
      cacheReadTokens: cacheRead,
      cacheWriteTokens: 0,
      reasoningTokens: thoughts ?? null,
    };
  }

  const { type } = z.object({ type: z.string() }).parse(event);

  if (type === 'message_start') {
    const { model, usage } = anthropicMessageStart.parse(event).message;
    return {
      model,
      inputTokens: usage.input_tokens,
      outputTokens: usage.output_tokens,
      cacheReadTokens: usage.cache_read_input_tokens ?? 0,
      cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
      reasoningTokens: null,
    };
  }

  if (type === 'message_delta') {
    if (before === undefined) {
      throw new UnreadableUsageError(
        'a message_delta arrived before its message_start',
      );
    }
    const { usage } = anthropicMessageDelta.parse(event);
    return {
      model: before.model,
      inputTokens: usage.input_tokens ?? before.inputTokens,
      outputTokens: usage.output_tokens,
      cacheReadTokens: usage.cache_read_input_tokens ?? before.cacheReadTokens,
      cacheWriteTokens:
        usage.cache_creation_input_tokens ?? before.cacheWriteTokens,
      reasoningTokens:
        usage.output_tokens_details?.thinking_tokens ?? before.reasoningTokens,
    };
  }

  if (type === 'response.completed' || type === 'response.incomplete') {
    const { model, usage } = openAiResponseEnded.parse(event).response;
    const cacheRead = usage.input_tokens_details.cached_tokens;
    const cacheWrite = usage.input_tokens_details.cache_write_tokens ?? 0;
    return {
      model,
      inputTokens: usage.input_tokens - cacheRead - cacheWrite,
      outputTokens: usage.output_tokens,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: cacheWrite,
      reasoningTokens: usage.output_tokens_details?.reasoning_tokens ?? null,
    };
  }

  return before;
}

/**
 * Whether an event's text might be the provider's end of an answer, so that
 * the many that cannot are not parsed for it.
 */
export function mayEndAnswer(text: string): boolean {
  return /"message_stop"|"message_delta"|"response\.completed"|"finishReason"/.test(
    text,
  );
}

/**
 * Whether an event is the provider's own end of its answer: Anthropic's
 * `message_stop`, or the `message_delta` that gives the stop reason;
 * OpenAI's `response.completed`; a Gemini chunk whose candidate has a
 * `finishReason`. An answer that never reached one was cut short or failed.
 */
export function endsAnswer(event: unknown): boolean {
  if (typeof event !== 'object' || event === null) return false;
  const fields = event as Record<string, unknown>;
  if (fields.type === 'message_stop' || fields.type === 'response.completed') {
    return true;
  }
  if (fields.type === 'message_delta') {
    const delta = fields.delta;
    return (
      typeof delta === 'object' &&
      delta !== null &&
      typeof (delta as Record<string, unknown>).stop_reason === 'string'
    );
  }
  const candidates = fields.candidates;
  return (
    Array.isArray(candidates) &&
    candidates.some(
      (candidate: unknown) =>
        typeof candidate === 'object' &&
        candidate !== null &&
        typeof (candidate as Record<string, unknown>).finishReason === 'string',
    )
  );
}
