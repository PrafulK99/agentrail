import { z } from 'zod';

/**
 * The answers to the closed questions some checks are judged by, asked
 * before scoring and kept beside the scan's evidence (`check-answers.json`),
 * so scoring the same scan again reads the same answers. A scan scored
 * without the file (scored before these questions existed, or by hand) has
 * none, and those checks are couldn't-check.
 */
export const READINESS_CHECK_QUESTIONS = [
  'public-api-docs',
  'developer-portal',
  'onboarding-signals',
] as const;

export const readinessCheckQuestionSchema = z.enum(READINESS_CHECK_QUESTIONS);

const answeredSchema = z
  .object({
    status: z.literal('answered'),
    answer: z.enum(['yes', 'no']),
    /** The model that answered, as configured (`cloudflare:clef`). */
    model: z.string().min(1),
    /** The question asked, `<id>@<version>`. */
    question: z.string().min(1),
  })
  .strict();

const unansweredSchema = z
  .object({
    status: z.literal('unanswered'),
    /** Our sentence for the check to show; the failure is logged and reported. */
    cause: z.string().min(1),
  })
  .strict();

export const readinessCheckAnswerSchema = z.discriminatedUnion('status', [
  answeredSchema,
  unansweredSchema,
]);

export const readinessCheckAnswersSchema = z
  .object({
    version: z.literal(1),
    answers: z
      .object({
        'public-api-docs': readinessCheckAnswerSchema,
        'developer-portal': readinessCheckAnswerSchema,
        // Asked since 2026-10-12: a file written before has none, and the
        // check it judges is couldn't-check for that scan.
        'onboarding-signals': readinessCheckAnswerSchema.optional(),
      })
      .strict(),
  })
  .strict()
  .meta({ id: 'AgentReadinessCheckAnswers' });

export type ReadinessCheckQuestion = z.infer<
  typeof readinessCheckQuestionSchema
>;
export type ReadinessCheckAnswer = z.infer<typeof readinessCheckAnswerSchema>;
export type ReadinessCheckAnswers = z.infer<typeof readinessCheckAnswersSchema>;
