import type { ConversationEventPayload } from '@agentrail/contracts';
import { z } from 'zod';

import { modelPriceOf } from '../../adapters/models-dev/model-prices.js';
import { InvariantViolationError } from '../../errors/index.js';
import { pricesForCall } from '../model-spend/index.js';
import type { ConversationEvent } from './repository.js';

/** The chat's provider and its name for the model, as the price list knows them. */
export interface PricedModel {
  readonly provider: string;
  readonly model: string;
}

/**
 * The model of a reply saved before the chat's model became a setting, which
 * stored no model: until then it was always Claude Haiku 5.5 on Anthropic.
 */
const BEFORE_THE_SETTING = { provider: 'anthropic', name: 'claude-haiku-5-5' };

/** One call's token counts, in Anthropic's terms, as a reply stores them. */
export const usageSchema = z.looseObject({
  input_tokens: z.number(),
  output_tokens: z.number(),
  cache_read_input_tokens: z.number().nullish(),
  cache_creation_input_tokens: z.number().nullish(),
});

/**
 * What one answer's model calls cost, each reply priced as the model that
 * wrote it, from the models.dev list. Every answer that made calls records
 * this once, however it ended: completed, stopped, failed, or left at a card a
 * new question rejected. `model` names the models that wrote its
 * replies; an answer with none names the chat's model now, which was asked.
 */
export function answerCost(
  questionId: string,
  events: readonly ConversationEvent[],
  chatModel: PricedModel,
): ConversationEventPayload<'cost'> {
  const writers: string[] = [];
  const cost = {
    questionId,
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    dollars: 0,
  };
  for (const reply of events) {
    if (reply.kind !== 'model_reply') continue;
    const writer = reply.payload.model ?? BEFORE_THE_SETTING;
    if (!writers.includes(writer.name)) writers.push(writer.name);
    // A reply stopped before the provider reported its usage is not counted.
    if (reply.payload.usage === null) continue;
    const usage = usageSchema.parse(reply.payload.usage);
    const call = {
      inputTokens: usage.input_tokens,
      outputTokens: usage.output_tokens,
      cacheReadTokens: usage.cache_read_input_tokens ?? 0,
      cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
    };
    const prices = pricesForCall(
      modelPriceOf(writer.provider, writer.name),
      call,
    );
    if (prices === null)
      throw new InvariantViolationError(
        `The price list has no price for ${writer.provider} ${writer.name}'s tokens`,
      );
    cost.inputTokens += call.inputTokens;
    cost.cacheReadTokens += call.cacheReadTokens;
    cost.cacheWriteTokens += call.cacheWriteTokens;
    cost.outputTokens += call.outputTokens;
    cost.dollars +=
      (call.inputTokens * prices.input +
        call.outputTokens * prices.output +
        call.cacheReadTokens * prices.cacheRead +
        call.cacheWriteTokens * prices.cacheWrite) /
      1_000_000;
  }
  return {
    ...cost,
    model: writers.length > 0 ? writers.join(' + ') : chatModel.model,
  };
}
