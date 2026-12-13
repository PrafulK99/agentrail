import { z } from 'zod';

/**
 * What a site is, decided before scoring and kept beside the scan's evidence
 * (`site-facts.json`), so scoring the same scan again reads the same answers.
 *
 * Code decides what the evidence shows (an OpenAPI description, a GraphQL
 * endpoint, an MCP server, an MCP App); a model answers one closed question
 * for each fact that is left. A fact nobody could decide is `undecided`, with
 * its cause, and every check that needs it is couldn't-check.
 */
export const READINESS_SITE_FACTS = [
  'api',
  'rest-api',
  'graphql-api',
  'developer-audience',
  'paid-product',
  'mcp-server',
  'mcp-app',
  'openapi',
] as const;

export const readinessSiteFactSchema = z.enum(READINESS_SITE_FACTS);

const decidedSchema = z
  .object({
    status: z.literal('decided'),
    answer: z.boolean(),
    source: z.enum(['evidence', 'model']),
    /** The model that answered, as configured (`cloudflare:clef`); null for evidence. */
    model: z.string().min(1).nullable(),
    /** The question asked, `<id>@<version>`; null for evidence. */
    question: z.string().min(1).nullable(),
    /** What the answer rests on: the evidence found, or the model's answer. */
    basis: z.string().min(1),
  })
  .strict();

const undecidedSchema = z
  .object({
    status: z.literal('undecided'),
    /** In the words of whatever stopped the decision. */
    cause: z.string().min(1),
    /**
     * Agents could not get into the homepage (refused, a bot-block page, a
     * timeout, a server error): the checks that need this fact still run, so
     * those that need the page fail with its cause.
     */
    agentsRefused: z.boolean(),
  })
  .strict();

export const readinessSiteFactAnswerSchema = z.discriminatedUnion('status', [
  decidedSchema,
  undecidedSchema,
]);

export const readinessSiteFactsSchema = z
  .object({
    version: z.literal(1),
    facts: z
      .object(
        Object.fromEntries(
          READINESS_SITE_FACTS.map((fact) => [
            fact,
            readinessSiteFactAnswerSchema,
          ]),
        ) as Record<
          (typeof READINESS_SITE_FACTS)[number],
          typeof readinessSiteFactAnswerSchema
        >,
      )
      .strict(),
  })
  .strict()
  .meta({ id: 'AgentReadinessSiteFacts' });

export type ReadinessSiteFact = z.infer<typeof readinessSiteFactSchema>;
export type ReadinessSiteFactAnswer = z.infer<
  typeof readinessSiteFactAnswerSchema
>;
export type ReadinessSiteFacts = z.infer<typeof readinessSiteFactsSchema>;
