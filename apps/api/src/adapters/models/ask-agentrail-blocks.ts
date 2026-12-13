import { z } from 'zod';

import {
  REASONING_BLOCK,
  SUMMARY_BLOCK,
  type ModelBlock,
} from '../../ports/ask-agentrail-model.js';
import type { ModelProvider } from '../../ports/model-client.js';

/**
 * The stored blocks that belong to one provider (`ports/ask-agentrail-model.ts`),
 * read the same way by every chat adapter.
 */

const summarySchema = z.looseObject({
  type: z.literal(SUMMARY_BLOCK),
  text: z.string(),
});

/** Anthropic's compaction block: its summary, null when it failed to write one. */
const compactionSchema = z.looseObject({
  type: z.literal('compaction'),
  content: z.string(),
});

/** How a summary reads to a model that did not write it as its own compaction. */
export function summaryAsText(summary: string): string {
  return `The conversation before this point was summarised to save space. The summary:\n\n${summary}`;
}

/** A summary block's text, as a model that did not write it reads it. */
export function summaryBlockText(block: ModelBlock): string {
  return summaryAsText(summarySchema.parse(block).text);
}

/** An Anthropic compaction block's summary, for a provider that cannot read the block. */
export function compactionText(block: ModelBlock): string {
  return summaryAsText(compactionSchema.parse(block).content);
}

const reasoningSchema = z.looseObject({
  type: z.literal(REASONING_BLOCK),
  provider: z.string(),
  model: z.string(),
  item: z.record(z.string(), z.unknown()),
});

/** The stored reasoning item, when this provider's model wrote it; otherwise nothing. */
export function reasoningFor(
  block: ModelBlock,
  provider: ModelProvider,
  model: string,
): Readonly<Record<string, unknown>> | undefined {
  const reasoning = reasoningSchema.parse(block);
  return reasoning.provider === provider && reasoning.model === model
    ? reasoning.item
    : undefined;
}
