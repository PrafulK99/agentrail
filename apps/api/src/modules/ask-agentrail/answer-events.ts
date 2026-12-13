import {
  canonicalUuidSchema,
  organizationRoleSchema,
} from '@agentrail/contracts';
import { z } from 'zod';

import type { WorkspaceAccessContext } from '../../access/access-context-service.js';
import type { AuthorizedPrincipal } from '../../ports/external-auth-access-token.js';

/**
 * What starts the answer job, and what it says while it runs. Both events
 * are sent after the transaction that saved their event commits; a send that
 * fails records the answer failed and reaches the caller.
 */

/** A question was saved: write its answer. Id `question-<questionId>`. */
export const QUESTION_SENT = 'ask-agentrail/question.sent';

/** A card was decided: run or skip its change, then go on. Id `decision-<decisionId>`. */
export const CARD_DECIDED = 'ask-agentrail/card.decided';

const instantSchema = z.iso.datetime().transform((value) => new Date(value));
const authoritySchema = z.object({ externalAuthUserId: z.string() }).strict();
const tokenFields = {
  tokenId: z.string(),
  issuedAt: instantSchema,
  expiresAt: instantSchema,
};

/**
 * The principal the API verified for the request that started the run, as
 * the event carries it: its times as ISO text. The job checks it again, as a
 * request does, so the person's role is read for every run.
 */
export const principalSchema = z.discriminatedUnion('mode', [
  z
    .object({
      mode: z.literal('direct_user'),
      caller: z
        .object({ type: z.literal('user'), externalAuthUserId: z.string() })
        .strict(),
      authority: authoritySchema,
      externalAuthSessionId: z.string(),
      externalAuthOrgId: z.string().exactOptional(),
      ...tokenFields,
    })
    .strict(),
  z
    .object({
      mode: z.literal('impersonated_user'),
      caller: z
        .object({ type: z.literal('support'), ref: z.string() })
        .strict(),
      authority: authoritySchema,
      externalAuthSessionId: z.string(),
      externalAuthOrgId: z.string().exactOptional(),
      ...tokenFields,
    })
    .strict(),
  z
    .object({
      mode: z.literal('claimed_agent'),
      caller: z.object({ type: z.literal('agent'), ref: z.string() }).strict(),
      authority: authoritySchema,
      externalAuthOrgId: z.string(),
      scopes: z.array(z.string()),
      ...tokenFields,
    })
    .strict(),
  z
    .object({
      mode: z.literal('connected_app'),
      caller: z
        .object({
          type: z.literal('app'),
          ref: z.string(),
          interface: z.enum(['cli', 'mcp']),
        })
        .strict(),
      authority: authoritySchema,
      externalAuthOrgId: z.string(),
      externalAuthSessionId: z.string(),
      readOnly: z.boolean(),
      ...tokenFields,
    })
    .strict(),
]) satisfies z.ZodType<AuthorizedPrincipal, unknown>;

/** The principal as an event carries it: JSON, its times as ISO text. */
export type PrincipalData = z.input<typeof principalSchema>;

export function principalData(principal: AuthorizedPrincipal): PrincipalData {
  return {
    ...principal,
    issuedAt: principal.issuedAt.toISOString(),
    expiresAt: principal.expiresAt.toISOString(),
  } as PrincipalData;
}

const conversationFields = {
  orgId: canonicalUuidSchema,
  workspaceId: canonicalUuidSchema,
  conversationId: canonicalUuidSchema,
  principal: principalSchema,
};

export const questionSentSchema = z
  .object({ ...conversationFields, questionId: canonicalUuidSchema })
  .strict();

export const cardDecidedSchema = z
  .object({ ...conversationFields, decisionId: canonicalUuidSchema })
  .strict();

/** Either event, by its name. */
export const answerRequestSchema = z.discriminatedUnion('name', [
  z.object({ name: z.literal(QUESTION_SENT), data: questionSentSchema }),
  z.object({ name: z.literal(CARD_DECIDED), data: cardDecidedSchema }),
]);

export type AnswerRequest = z.output<typeof answerRequestSchema>;
export type QuestionSent = z.input<typeof questionSentSchema>;
export type CardDecided = z.input<typeof cardDecidedSchema>;

/**
 * The person's access as the job's `access` step returns it, read back: a
 * step's result is stored as JSON between steps, so its times travel as text.
 */
export const workspaceAccessSchema = z
  .object({
    principal: principalSchema,
    userId: z.string(),
    attribution: z
      .object({
        caller: z.discriminatedUnion('type', [
          z.object({ type: z.literal('user'), userId: z.string() }).strict(),
          z.object({ type: z.literal('support'), ref: z.string() }).strict(),
          z.object({ type: z.literal('agent'), ref: z.string() }).strict(),
          z
            .object({
              type: z.literal('app'),
              ref: z.string(),
              interface: z.enum(['cli', 'mcp']),
            })
            .strict(),
        ]),
        authorityUserId: z.string(),
        authenticationMode: z.enum([
          'direct_user',
          'impersonated_user',
          'claimed_agent',
          'connected_app',
        ]),
      })
      .strict(),
    orgId: z.string(),
    externalAuthOrgId: z.string(),
    membershipId: z.string(),
    role: organizationRoleSchema,
    workspaceId: z.string(),
  })
  .strict() satisfies z.ZodType<WorkspaceAccessContext, unknown>;

/** The access as a step returns it: JSON, its times as ISO text. */
export type WorkspaceAccessData = z.input<typeof workspaceAccessSchema>;

/** Sends the two events, after their commit. */
export interface AnswerRequests {
  questionSent(data: QuestionSent): Promise<void>;
  cardDecided(data: CardDecided): Promise<void>;
}

/**
 * The conversation's live channel. The database is the record: these
 * only show an answer while it is written.
 */
export interface ConversationLive {
  /** One piece of the answer's text, as the model streams it. */
  text(conversationId: string, piece: string): Promise<void>;
  /** The tool area a reply asked for; the web app words it. */
  status(conversationId: string, area: string): Promise<void>;
  /** Events were saved up to this one: the window reads them. */
  saved(conversationId: string, lastEventId: string): Promise<void>;
}

/** A subscription to one conversation's channel, for the browser. */
export interface RealtimeTokens {
  token(
    conversationId: string,
  ): Promise<{ readonly token: string; readonly apiBaseUrl?: string }>;
}
