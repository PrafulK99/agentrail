import { z } from 'zod';

/**
 * What Workers AI answers for a Clef request: a yes/no is
 * `{ type: 'noul', noul }`, the probability of yes; a pick is
 * `{ type: 'choice', choice }`. Only what the readers here use is checked;
 * the envelope's other fields (usage, messages) are left out.
 */
const noulAnswerSchema = z.object({
  type: z.literal('noul'),
  noul: z.number(),
});
const choiceAnswerSchema = z.object({
  type: z.literal('choice'),
  choice: z.string(),
});

/** A single-question answer: readiness asks one closed question per call. */
export const clefDecisionSchema = z.object({
  result: z.object({
    answers: z.object({
      answer: z.discriminatedUnion('type', [
        noulAnswerSchema,
        choiceAnswerSchema,
      ]),
    }),
  }),
});

/**
 * What Workers AI's OpenAI-compatible chat endpoint answers, as the persona
 * lab recorded it (2026-10-19): the first choice's text, and the tokens the
 * call spent. Only what the persona reads is checked.
 */
const chatChoiceSchema = z.object({
  message: z.object({ content: z.string() }),
});

export const chatCompletionSchema = z.object({
  // At least one choice: the first is the reply.
  choices: z.tuple([chatChoiceSchema]).rest(chatChoiceSchema),
  usage: z.object({
    prompt_tokens: z.number().int().nonnegative(),
    completion_tokens: z.number().int().nonnegative(),
  }),
});

/**
 * The envelope Workers AI answers a failure with: each error a code and
 * Cloudflare's own sentence ("10000: Authentication error").
 */
export const errorEnvelopeSchema = z.object({
  errors: z.array(z.object({ code: z.number(), message: z.string() })).min(1),
});
