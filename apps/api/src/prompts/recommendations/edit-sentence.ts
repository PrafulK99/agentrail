import { z } from 'zod';

import type { ModelQuestion } from '../../ports/model-client.js';

/**
 * Check 3 of an edit: one closed question per added sentence or table row,
 * "do the cited facts state this?". The value-token check catches an
 * invented number or name; only this catches a plain-word claim such as
 * "also supports Windows" citing a real instance-types fact.
 *
 * NOT WIRED. It counts only after it agrees with sentences a person has
 * labelled, measured small and cheapest first with the call count and cost
 * per call stated before any spend.
 * Until then no client is passed and no edit is stored. Bump `PROMPT_VERSION`
 * with any change to a word below.
 */
export const PROMPT_VERSION = 1;
export const SENTENCE_MODEL_ROUTE = 'anthropic:claude-haiku-5-5';

export const SENTENCE_SYSTEM =
  'You check one sentence against facts. Answer yes only when the facts, read literally, state everything the sentence says. ' +
  'Anything the sentence says that the facts do not state, even if likely true, is no.';

export const SENTENCE_ANSWER_SCHEMA = {
  name: 'stated',
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['answer'],
    properties: { answer: { type: 'string', enum: ['yes', 'no'] } },
  },
} as const;

export const sentenceAnswerSchema = z.strictObject({
  answer: z.enum(['yes', 'no']),
});

export function sentenceQuestion(input: {
  readonly sentence: string;
  readonly facts: readonly {
    readonly value: string;
    readonly excerpt: string | null;
  }[];
}): ModelQuestion {
  return {
    model: SENTENCE_MODEL_ROUTE.split(':')[1] ?? SENTENCE_MODEL_ROUTE,
    system: SENTENCE_SYSTEM,
    user: [
      '<facts>',
      ...input.facts.map(
        (fact) =>
          `<fact>${fact.value}${fact.excerpt === null ? '' : ` (source: ${fact.excerpt})`}</fact>`,
      ),
      '</facts>',
      `<sentence>${input.sentence}</sentence>`,
      'Do the facts state this sentence?',
    ].join('\n'),
    answerSchema: SENTENCE_ANSWER_SCHEMA,
    maxTokens: 16,
  };
}
