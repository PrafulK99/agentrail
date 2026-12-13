import { z } from 'zod';

/**
 * What a run's image, the credential gateway and the control plane exchange
 * when the agent stops to ask the developer something.
 *
 * The image sends the question to the gateway with its run token; the gateway
 * streams it on unchanged, with its stamp and the execution its token named in
 * headers of its own; the control plane answers as the run's default persona.
 * The persona's instructions never cross this wire: the agent can read
 * anything in its container, and it must not read them.
 */

/**
 * How the image saw the question: the agent called its own ask tool, it went
 * to sleep straight after a message (Codex), or its turn ended in plain text.
 * Only the last needs the persona to decide whether the agent is waiting.
 */
export const SIMULATION_PERSONA_VIAS = ['tool', 'sleep', 'turn'] as const;

export const simulationPersonaViaSchema = z.enum(SIMULATION_PERSONA_VIAS);

/** One choice the agent offered with its question, as the agent wrote it. */
export const simulationPersonaOptionSchema = z
  .object({
    label: z.string().min(1),
    description: z.string().optional(),
  })
  .strict();

/**
 * How many of the attempt's earlier exchanges the image sends with a
 * question. The persona keeps no record of what it said: without them it
 * answered an agent that had stopped, on something it had already said it
 * did not have, again and again (654 of 735 answers across prod's failed
 * readiness runs, 2026-11-19).
 */
export const SIMULATION_PERSONA_EARLIER_LIMIT = 3;

/** One of the attempt's earlier questions, and the persona's reply to it. */
export const simulationPersonaEarlierSchema = z
  .object({
    asked: z.string().min(1),
    reply: z.string(),
  })
  .strict();

/**
 * What the image sends, and what the control plane reads: the agent's own
 * words, any choices it offered, and the attempt's last exchanges, oldest
 * first. Strict, so a body naming an execution is refused: the execution
 * travels only in the gateway's own header.
 */
export const simulationPersonaQuestionSchema = z
  .object({
    via: simulationPersonaViaSchema,
    agentText: z.string().min(1),
    options: z.array(simulationPersonaOptionSchema),
    earlier: z
      .array(simulationPersonaEarlierSchema)
      .max(SIMULATION_PERSONA_EARLIER_LIMIT)
      .optional(),
  })
  .strict();

/** One node of a page's accessibility tree, flattened, with our own 1-based number. */
export const simulationPageNodeSchema = z
  .object({
    n: z.number().int().min(1),
    role: z.string(),
    name: z.string(),
    value: z.string().optional(),
  })
  .strict();

/** What a page question asks the persona to name on the page. */
export const SIMULATION_PAGE_PURPOSES = [
  'login_fields',
  'consent_button',
  'signed_in',
] as const;

/**
 * A page of the run's browser, sent by the proxy container for the test
 * login's sign-in or by the driver for a consent (runtime LLD 3.3).
 */
export const simulationPersonaPageSchema = z
  .object({
    purpose: z.enum(SIMULATION_PAGE_PURPOSES),
    page: z
      .object({ url: z.string(), nodes: z.array(simulationPageNodeSchema) })
      .strict(),
    /**
     * Caller accepts `{ node: null }` for `consent_button` when no button on
     * the page approves the request. An older runner or base image never sends
     * this field and parses `{ node }` as an integer only, so omitting it
     * preserves the previous API failure behavior during rolling deploys.
     */
    acceptsNullNode: z.boolean().optional(),
  })
  .strict();

/** The persona route's body: an agent's question, or a page. */
export const simulationPersonaRequestSchema = z.union([
  simulationPersonaQuestionSchema,
  simulationPersonaPageSchema,
]);

/** What the simulated user does with its own hands before its words reach the agent. */
export const simulationPersonaActionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('open_link'), url: z.string().min(1) }).strict(),
  z.object({ kind: z.literal('approve_consent') }).strict(),
]);

/** `null` is the persona saying the agent is not waiting on it. */
export const simulationPersonaReplySchema = z
  .object({
    reply: z.string().min(1).nullable(),
    action: simulationPersonaActionSchema.optional(),
  })
  .strict();

/**
 * What the persona says a page after a sign-in, or a restored state, shows:
 * the signed-in product; a sign-in page or a session-expired screen (the
 * saved sign-in is gone); a second factor asked; or an account, organization
 * or app error. Only `signed_out` says the saved sign-in is stale.
 */
export const SIMULATION_SIGNED_IN_STATES = [
  'signed_in',
  'signed_out',
  'second_factor',
  'error',
] as const;

/** The answer to `login_fields`: 1-based node numbers on the page. */
export const simulationPersonaLoginFieldsAnswerSchema = z
  .object({
    login: z.number().int().min(1),
    password: z.number().int().min(1),
    submit: z.number().int().min(1),
  })
  .strict();

/**
 * The answer to `consent_button`: a 1-based node number on the page, or
 * `null` when no button on the page approves the request.
 */
export const simulationPersonaConsentButtonAnswerSchema = z
  .object({ node: z.number().int().min(1).nullable() })
  .strict();

/** The answer to `signed_in`: the page's sign-in state. */
export const simulationPersonaSignedInAnswerSchema = z
  .object({ state: z.enum(SIMULATION_SIGNED_IN_STATES) })
  .strict();

/** The answer to a page: the node numbers, `null` when no consent button exists, or the page's state. */
export const simulationPersonaPageAnswerSchema = z.union([
  simulationPersonaLoginFieldsAnswerSchema,
  simulationPersonaConsentButtonAnswerSchema,
  simulationPersonaSignedInAnswerSchema,
]);

export type SimulationPersonaVia = z.infer<typeof simulationPersonaViaSchema>;
export type SimulationPersonaOption = z.infer<
  typeof simulationPersonaOptionSchema
>;
export type SimulationPersonaQuestion = z.infer<
  typeof simulationPersonaQuestionSchema
>;
export type SimulationPersonaReply = z.infer<
  typeof simulationPersonaReplySchema
>;
export type SimulationPageNode = z.infer<typeof simulationPageNodeSchema>;
export type SimulationPagePurpose = (typeof SIMULATION_PAGE_PURPOSES)[number];
export type SimulationSignedInState =
  (typeof SIMULATION_SIGNED_IN_STATES)[number];
export type SimulationPersonaPage = z.infer<typeof simulationPersonaPageSchema>;
export type SimulationPersonaRequest = z.infer<
  typeof simulationPersonaRequestSchema
>;
export type SimulationPersonaAction = z.infer<
  typeof simulationPersonaActionSchema
>;
export type SimulationPersonaPageAnswer = z.infer<
  typeof simulationPersonaPageAnswerSchema
>;
