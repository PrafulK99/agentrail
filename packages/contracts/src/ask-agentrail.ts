import { z } from 'zod';

import { canonicalUuidSchema, cursorSchema } from './auth-tenancy/common.js';

// Ask Agentrail: a person's chat, stored as
// one append-only log of events per conversation.
// Each list is the
// spec's closed set, and CONVERSATION_EVENT_KINDS matches its PostgreSQL enum
// (proven by the API's contracts-database-enum-parity test).

export const CONVERSATION_EVENT_KINDS = [
  'question',
  'model_reply',
  'tool_result',
  'approval_card',
  'decision',
  'stop',
  'answer_ended',
  'cost',
  'rating',
  'deleted',
  'compaction',
] as const;
/** The longest question a person can send (product decision 2026-10-27). */
export const QUESTION_MAX_CHARACTERS = 4_000;
/** How an answer ended; a failure's cause goes to the log and Sentry only. */
export const ANSWER_OUTCOMES = ['completed', 'stopped', 'failed'] as const;
export const ANSWER_RATINGS = ['up', 'down'] as const;

export const conversationEventKindSchema = z.enum(CONVERSATION_EVENT_KINDS);
export const answerOutcomeSchema = z.enum(ANSWER_OUTCOMES);
export const answerRatingSchema = z.enum(ANSWER_RATINGS);

/**
 * One stored model object, in Anthropic's Messages shape whichever provider
 * wrote it: a content block, a compaction or summary block, or a reply's
 * usage. The model adapters own their shape; a provider's own blocks are
 * stored as given because a thinking block's signature, or an OpenAI model's
 * encrypted reasoning, is checked when it is sent back.
 */
const modelBlockSchema = z.record(z.string(), z.unknown());

/** The kinds of record a page can be about. */
export const PAGE_RECORD_KINDS = [
  'run',
  'recommendation',
  'workflow',
  'readiness_scan',
] as const;

/** The page the person asked from, as the chat window read it. */
export const pageContextSchema = z
  .object({
    label: z.string(),
    path: z.string(),
    from: z.string().optional(),
    to: z.string().optional(),
    /** The one record the page is about, by its id and the name it shows. */
    record: z
      .object({
        kind: z.enum(PAGE_RECORD_KINDS),
        id: canonicalUuidSchema,
        name: z.string(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .meta({ id: 'AskAgentrailPageContext' });

// Each kind's payload (database-design §4), checked on every write and read.

export const questionPayloadSchema = z
  .object({
    text: z.string(),
    pageContext: pageContextSchema,
    /** Auto-approve was on in the conversation when it was asked. */
    autoApprove: z.boolean().optional(),
  })
  .strict();

export const modelReplyPayloadSchema = z
  .object({
    content: z.array(modelBlockSchema),
    // Both null for a reply the person stopped before the provider finished
    // it, or before it started.
    stopReason: z.string().nullable(),
    usage: modelBlockSchema.nullable(),
    // The provider and its name for the model that wrote the reply, which it
    // is priced as. Absent on a reply saved before the chat's model became a
    // setting: every one of those was Claude Haiku 5.5 on Anthropic.
    model: z
      .object({ provider: z.string(), name: z.string() })
      .strict()
      .optional(),
  })
  .strict();

// A chart in an answer: what
// the chat asks for, checked by the API before it is saved and drawn by the
// web app. Every value is a number a result of the same answer returned.

export const CHART_KINDS = ['bar', 'ring', 'line', 'stacked_bar'] as const;

/** How values read: `share` is 0 to 1, shown as a percentage. */
export const CHART_UNITS = [
  'count',
  'share',
  'usd',
  'tokens',
  'seconds',
] as const;

/**
 * The chart as the chat's model is given it, unnamed: a named schema becomes a
 * `$ref` in JSON Schema, and a tool's input must be an object at its top.
 */
export const chartInputSchema = z
  .object({
    kind: z
      .enum(CHART_KINDS)
      .describe(
        'bar compares a few things; ring shows the shares of one whole; line shows a value over days, weeks or months; stacked_bar splits each period.',
      ),
    title: z.string().min(1).describe("The chart's title."),
    scope: z
      .string()
      .min(1)
      .describe('One line: the dates and what was counted.'),
    unit: z
      .enum(CHART_UNITS)
      .describe(
        'How values read. share is 0 to 1, as rates are returned, and shows as a percentage.',
      ),
    categories: z
      .array(z.string().min(1))
      .min(2)
      .describe(
        "The bars' or shares' labels, or the periods of a line or stacked bar, in order.",
      ),
    series: z
      .array(
        z
          .object({
            label: z.string().min(1),
            values: z
              .array(z.number().nullable())
              .describe(
                'One value per category, exactly as a result returned it; null only in a line, for a period with nothing to count.',
              ),
          })
          .strict(),
      )
      .min(1)
      .describe(
        'One series for bar and ring; one or more for line and stacked_bar.',
      ),
    link: z
      .object({
        label: z.string().min(1),
        path: z
          .string()
          // `//host` and `/\host` leave the app: browsers read both as a host.
          .regex(/^\/(?![/\\])/u)
          .describe('A path of the app, such as /executions.'),
      })
      .strict()
      .optional()
      .describe('The page that shows the full data.'),
  })
  .strict()
  .superRefine((chart, context) => {
    for (const series of chart.series) {
      if (series.values.length !== chart.categories.length)
        context.addIssue({
          code: 'custom',
          message: `Series ${series.label} has ${String(series.values.length)} values for ${String(chart.categories.length)} categories; give one value per category.`,
        });
      if (
        chart.unit === 'share' &&
        series.values.some((v) => v !== null && (v < 0 || v > 1))
      )
        context.addIssue({
          code: 'custom',
          message:
            'A share is between 0 and 1, as rates are returned; give it as returned.',
        });
      if (chart.kind !== 'line' && series.values.includes(null))
        context.addIssue({
          code: 'custom',
          message: 'Only a line can leave a value empty.',
        });
    }
    if (
      (chart.kind === 'bar' || chart.kind === 'ring') &&
      chart.series.length !== 1
    )
      context.addIssue({
        code: 'custom',
        message: `A ${chart.kind} chart takes one series.`,
      });
  });

export const chartSchema = chartInputSchema.meta({ id: 'ConversationChart' });

export type Chart = z.infer<typeof chartSchema>;
export type ChartUnit = (typeof CHART_UNITS)[number];

/**
 * What the ids and keys a card's input and before carry read as, by field
 * (`topicId`, `workflowId`, `agentModelIds`, `productKey`, `competitorKey`):
 * the names on the person's pages, read when the card was made, so a card
 * names what it changes instead of showing bare ids.
 */
const cardLabelsSchema = z.record(z.string(), z.record(z.string(), z.string()));

export const toolResultPayloadSchema = z
  .object({
    toolUseId: z.string(),
    ok: z.boolean(),
    summary: z.string().optional(),
    // In full, as sent to the model: a later call sends it again, and running
    // the tool again could give different data.
    content: z.string(),
    // A chart the check accepted: the browser view shows it from this event
    // alone, since a page of events can start after the reply that asked.
    chart: chartInputSchema.optional(),
    // A change made with no card while auto-approve was on: what
    // it was and its values before, so the thread shows it as done.
    change: z
      .object({
        tool: z.string(),
        input: z.record(z.string(), z.unknown()),
        before: z.record(z.string(), z.unknown()).optional(),
        /** As on a card: the scenario's ask, its tags' names, and its ids' labels. */
        subject: z.string().optional(),
        tagNames: z.record(z.string(), z.string()).optional(),
        labels: cardLabelsSchema.optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

/**
 * What a run on a card spends: each agent model's runs
 * and the measured average of one of its runs in the workspace over `days`,
 * with the priced runs it is over; null when none was priced. Never a total.
 * `every` is set on a schedule change that adds runs: its runs are the ones
 * it adds each day or week, not runs started once.
 */
export const approvalCardSpendSchema = z
  .object({
    days: z.number().int().positive(),
    every: z.enum(['day', 'week']).optional(),
    pairs: z.array(
      z
        .object({
          agent: z.string(),
          model: z.string(),
          runs: z.number().int().positive(),
          pricedRuns: z.number().int().nonnegative(),
          perRunUsd: z.string().nullable(),
        })
        .strict(),
    ),
  })
  .strict()
  .meta({ id: 'ConversationCardSpend' });

export const approvalCardPayloadSchema = z
  .object({
    toolUseId: z.string(),
    tool: z.string(),
    input: z.record(z.string(), z.unknown()),
    /** An edit's current values of the fields it sets, read when the card was made. */
    before: z.record(z.string(), z.unknown()).optional(),
    spend: approvalCardSpendSchema.optional(),
    /**
     * A run-now card's scenario and agent model by name, read when the card
     * was made; the input keeps their ids.
     */
    names: z
      .object({ scenario: z.string(), agentModel: z.string() })
      .strict()
      .optional(),
    /** An edit's record by name, read when the card was made: a scenario's ask. */
    subject: z.string().optional(),
    /** Names for the tag ids an edit's input and before carry, read when the card was made. */
    tagNames: z.record(z.string(), z.string()).optional(),
    labels: cardLabelsSchema.optional(),
  })
  .strict();

export const decisionPayloadSchema = z
  .object({
    cardId: canonicalUuidSchema,
    approved: z.boolean(),
    /** Approved with "Approve and turn on auto-approve". */
    autoApprove: z.boolean().optional(),
  })
  .strict();

export const stopPayloadSchema = z
  .object({ questionId: canonicalUuidSchema })
  .strict();

export const answerEndedPayloadSchema = z
  .object({ questionId: canonicalUuidSchema, outcome: answerOutcomeSchema })
  .strict();

export const costPayloadSchema = z
  .object({
    questionId: canonicalUuidSchema,
    model: z.string(),
    inputTokens: z.number().int().nonnegative(),
    cacheReadTokens: z.number().int().nonnegative(),
    cacheWriteTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    dollars: z.number().nonnegative(),
  })
  .strict();

/** An answer is rated once: a rating cannot be changed. */
export const ratingPayloadSchema = z
  .object({ answerId: canonicalUuidSchema, value: answerRatingSchema })
  .strict();

export const deletedPayloadSchema = z.object({}).strict();

/** The compaction: Anthropic's block as returned, or another provider's summary block. */
export const compactionPayloadSchema = modelBlockSchema;

export const CONVERSATION_EVENT_PAYLOAD_SCHEMAS = {
  question: questionPayloadSchema,
  model_reply: modelReplyPayloadSchema,
  tool_result: toolResultPayloadSchema,
  approval_card: approvalCardPayloadSchema,
  decision: decisionPayloadSchema,
  stop: stopPayloadSchema,
  answer_ended: answerEndedPayloadSchema,
  cost: costPayloadSchema,
  rating: ratingPayloadSchema,
  deleted: deletedPayloadSchema,
  compaction: compactionPayloadSchema,
} as const satisfies Record<ConversationEventKind, z.ZodType>;

// Routes (lld §3), all under /v1/workspaces/:workspaceId/ask-agentrail.

export const conversationParamsSchema = z
  .object({
    workspaceId: canonicalUuidSchema,
    conversationId: canonicalUuidSchema,
  })
  .strict()
  .meta({ id: 'ConversationParams' });

export const conversationCardParamsSchema = z
  .object({
    workspaceId: canonicalUuidSchema,
    conversationId: canonicalUuidSchema,
    cardId: canonicalUuidSchema,
  })
  .strict()
  .meta({ id: 'ConversationCardParams' });

export const conversationAnswerParamsSchema = z
  .object({
    workspaceId: canonicalUuidSchema,
    conversationId: canonicalUuidSchema,
    answerId: canonicalUuidSchema,
  })
  .strict()
  .meta({ id: 'ConversationAnswerParams' });

/**
 * Whether the runtime knows the name. Intl throws a RangeError for a name it
 * does not know, and accepts aliases such as "Asia/Calcutta" and "UTC" that
 * browsers report.
 */
function knownTimeZone(name: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: name });
    return true;
  } catch (error) {
    if (error instanceof RangeError) return false;
    throw error;
  }
}

/**
 * Starts a conversation, or asks in one. `timeZone` is the browser's own
 * (`Intl.DateTimeFormat().resolvedOptions().timeZone`): a limit refusal says
 * when the person can ask again in their local time.
 */
export const conversationQuestionRequestSchema = z
  .object({
    // A question longer than this could not be answered, and it would stay
    // in the conversation's history and fail every answer after it.
    text: z
      .string()
      .trim()
      .min(1)
      .max(
        QUESTION_MAX_CHARACTERS,
        'Keep a question to 4,000 characters or fewer',
      ),
    pageContext: pageContextSchema,
    timeZone: z
      .string()
      .refine(knownTimeZone, 'Send an IANA time zone name, like Asia/Kolkata'),
    /** Auto-approve is on in this conversation. */
    autoApprove: z.boolean().optional(),
  })
  .strict()
  .meta({ id: 'ConversationQuestionRequest' });

export const cardDecisionRequestSchema = z
  .object({
    approved: z.boolean(),
    /** Approve and turn on auto-approve for the conversation. */
    autoApprove: z.boolean().optional(),
  })
  .strict()
  .meta({ id: 'CardDecisionRequest' });

export const answerRatingRequestSchema = z
  .object({ value: answerRatingSchema })
  .strict()
  .meta({ id: 'AnswerRatingRequest' });

export const conversationEventsQuerySchema = z
  .object({ after: canonicalUuidSchema.optional() })
  .strict()
  .meta({ id: 'ConversationEventsQuery' });

export const conversationListItemSchema = z
  .object({
    id: canonicalUuidSchema,
    title: z.string(),
  })
  .strict()
  .meta({ id: 'ConversationListItem' });

/** The caller's own conversations, most recently active first. */
export const conversationListResponseSchema = z
  .object({
    items: z.array(conversationListItemSchema),
    nextCursor: cursorSchema.nullable(),
    availability: z.discriminatedUnion('available', [
      z.object({ available: z.literal(true) }).strict(),
      z.object({ available: z.literal(false), reason: z.string() }).strict(),
    ]),
  })
  .strict()
  .meta({ id: 'ConversationListResponse' });

// The browser view (lld §4.4): what the events become. Tool results,
// thinking, tool calls, cost, stops and compaction never leave the API.

export const questionViewItemSchema = z
  .object({
    kind: z.literal('question'),
    id: canonicalUuidSchema,
    text: z.string(),
  })
  .strict()
  .meta({ id: 'ConversationQuestion' });

export const answerTextViewItemSchema = z
  .object({
    kind: z.literal('answer_text'),
    id: canonicalUuidSchema,
    text: z.string(),
  })
  .strict()
  .meta({ id: 'ConversationAnswerText' });

export const cardViewItemSchema = z
  .object({
    kind: z.literal('card'),
    id: canonicalUuidSchema,
    title: z.string(),
    /**
     * Every field a new record saves; for an edit, only the fields that
     * change, each with its value before.
     */
    fields: z.array(
      z
        .object({
          label: z.string(),
          value: z.string(),
          before: z.string().optional(),
        })
        .strict(),
    ),
    /** For an edit: how many fields it sets that stay as they are. */
    unchanged: z.number().int().nonnegative().optional(),
    spend: approvalCardSpendSchema.optional(),
  })
  .strict()
  .meta({ id: 'ConversationCard' });

/**
 * An approved run-now card's outcome: the run it
 * started, which the card follows, or why nothing ran. It comes from the
 * card's saved result, which a later read than the card's can bring, so the
 * browser joins it to its card by `cardId`, as it joins a decision.
 */
export const cardRunViewItemSchema = z
  .object({
    kind: z.literal('card_run'),
    cardId: canonicalUuidSchema,
    run: z.discriminatedUnion('kind', [
      z
        .object({ kind: z.literal('started'), id: canonicalUuidSchema })
        .strict(),
      z.object({ kind: z.literal('not_run'), reason: z.string() }).strict(),
    ]),
  })
  .strict()
  .meta({ id: 'ConversationCardRun' });

export const decisionViewItemSchema = z
  .object({
    kind: z.literal('decision'),
    cardId: canonicalUuidSchema,
    approved: z.boolean(),
  })
  .strict()
  .meta({ id: 'ConversationDecision' });

export const endedViewItemSchema = z
  .object({
    kind: z.literal('ended'),
    id: canonicalUuidSchema,
    outcome: answerOutcomeSchema,
    // The question to ask again when the answer failed.
    retryText: z.string().optional(),
  })
  .strict()
  .meta({ id: 'ConversationAnswerEnded' });

/**
 * A rating of the answer whose end is `answerId`. An answer can span several
 * replies, so its thumbs sit on its end. An answer is rated once.
 */
export const ratingViewItemSchema = z
  .object({
    kind: z.literal('rating'),
    answerId: canonicalUuidSchema,
    value: answerRatingSchema,
  })
  .strict()
  .meta({ id: 'ConversationAnswerRating' });

/** A change made with no card while auto-approve was on. */
export const changeViewItemSchema = z
  .object({
    kind: z.literal('change'),
    id: canonicalUuidSchema,
    title: z.string(),
    fields: z.array(
      z
        .object({
          label: z.string(),
          value: z.string(),
          before: z.string().optional(),
        })
        .strict(),
    ),
    unchanged: z.number().int().nonnegative().optional(),
  })
  .strict()
  .meta({ id: 'ConversationChange' });

/** An accepted chart; `id` is its saved result's event. */
export const chartViewItemSchema = z
  .object({
    kind: z.literal('chart'),
    id: canonicalUuidSchema,
    chart: chartSchema,
  })
  .strict()
  .meta({ id: 'ConversationChartItem' });

export const conversationViewItemSchema = z
  .discriminatedUnion('kind', [
    questionViewItemSchema,
    answerTextViewItemSchema,
    chartViewItemSchema,
    changeViewItemSchema,
    cardViewItemSchema,
    cardRunViewItemSchema,
    decisionViewItemSchema,
    endedViewItemSchema,
    ratingViewItemSchema,
  ])
  .meta({ id: 'ConversationViewItem' });

/**
 * The view of a page of the events after `after`, or from the first.
 * `lastEventId` is the newest event read, which the next read passes as
 * `after`: not every event becomes an item, so the items alone cannot say
 * where the read stopped. `more` says events remain after it.
 */
export const conversationEventsResponseSchema = z
  .object({
    items: z.array(conversationViewItemSchema),
    lastEventId: canonicalUuidSchema.nullable(),
    more: z.boolean(),
  })
  .strict()
  .meta({ id: 'ConversationEventsResponse' });

export const conversationQuestionResponseSchema = z
  .object({
    conversation: conversationListItemSchema,
    question: questionViewItemSchema,
  })
  .strict()
  .meta({ id: 'ConversationQuestionResponse' });

export const cardDecisionResponseSchema = decisionViewItemSchema;

export const conversationStopResponseSchema = z
  .object({ questionId: canonicalUuidSchema })
  .strict()
  .meta({ id: 'ConversationStopResponse' });

export const answerRatingResponseSchema = z
  .object({ answerId: canonicalUuidSchema, value: answerRatingSchema })
  .strict()
  .meta({ id: 'AnswerRatingResponse' });

export const conversationDeletionResponseSchema = z
  .object({ deletedConversationId: canonicalUuidSchema })
  .strict()
  .meta({ id: 'ConversationDeletionResponse' });

/**
 * A subscription to one conversation's live channel. `token` is the key
 * Inngest signed for the channel and its topics; the browser passes it to
 * `subscribe` unread. `apiBaseUrl` is the realtime address the API itself
 * uses, present only with a local Inngest dev server; deployed, the SDK
 * reaches Inngest Cloud on its own.
 */
export const realtimeTokenResponseSchema = z
  .object({ token: z.string(), apiBaseUrl: z.string().optional() })
  .strict()
  .meta({ id: 'ConversationRealtimeTokenResponse' });

// The live channel's three topics (lld §7). The database is the record; these
// only show an answer while it is written.

/** One piece of the answer's text as the model streams it. */
export const liveTextSchema = z.object({ piece: z.string() }).strict();
/** The tool area a reply asked for; the web app turns it into a status line. */
export const liveStatusSchema = z.object({ area: z.string() }).strict();
/** A reply was saved: read the events after the last one seen. */
export const liveSavedSchema = z
  .object({ lastEventId: canonicalUuidSchema })
  .strict();

export type ConversationEventKind = (typeof CONVERSATION_EVENT_KINDS)[number];
export type AnswerOutcome = (typeof ANSWER_OUTCOMES)[number];
export type AnswerRating = (typeof ANSWER_RATINGS)[number];
export type PageContext = z.infer<typeof pageContextSchema>;
export type ApprovalCardSpend = z.infer<typeof approvalCardSpendSchema>;
export type ConversationEventPayload<
  Kind extends ConversationEventKind = ConversationEventKind,
> = z.infer<(typeof CONVERSATION_EVENT_PAYLOAD_SCHEMAS)[Kind]>;
export type ConversationParams = z.infer<typeof conversationParamsSchema>;
export type ConversationCardParams = z.infer<
  typeof conversationCardParamsSchema
>;
export type ConversationAnswerParams = z.infer<
  typeof conversationAnswerParamsSchema
>;
export type ConversationQuestionRequest = z.infer<
  typeof conversationQuestionRequestSchema
>;
export type CardDecisionRequest = z.infer<typeof cardDecisionRequestSchema>;
export type AnswerRatingRequest = z.infer<typeof answerRatingRequestSchema>;
export type ConversationEventsQuery = z.infer<
  typeof conversationEventsQuerySchema
>;
export type ConversationListItem = z.infer<typeof conversationListItemSchema>;
export type ConversationListResponse = z.infer<
  typeof conversationListResponseSchema
>;
export type ConversationViewItem = z.infer<typeof conversationViewItemSchema>;
export type ConversationEventsResponse = z.infer<
  typeof conversationEventsResponseSchema
>;
export type ConversationQuestionResponse = z.infer<
  typeof conversationQuestionResponseSchema
>;
export type CardDecisionResponse = z.infer<typeof cardDecisionResponseSchema>;
export type ConversationStopResponse = z.infer<
  typeof conversationStopResponseSchema
>;
export type AnswerRatingResponse = z.infer<typeof answerRatingResponseSchema>;
export type ConversationDeletionResponse = z.infer<
  typeof conversationDeletionResponseSchema
>;
export type RealtimeTokenResponse = z.infer<typeof realtimeTokenResponseSchema>;
export type LiveText = z.infer<typeof liveTextSchema>;
export type LiveStatus = z.infer<typeof liveStatusSchema>;
export type LiveSaved = z.infer<typeof liveSavedSchema>;
