import type { AgentTool } from '../agent-tools/definition.js';
import type {
  AnswerRatingRequest,
  AnswerRatingResponse,
  CardDecisionRequest,
  CardDecisionResponse,
  ConversationDeletionResponse,
  ConversationEventsResponse,
  ConversationListResponse,
  ConversationQuestionRequest,
  ConversationQuestionResponse,
  ConversationStopResponse,
  PaginationQuery,
  RealtimeTokenResponse,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import {
  accessContextService,
  type AccessContextService,
  type OrganizationAccessContext,
} from '../../access/access-context-service.js';
import {
  decodeTimestampIdCursor,
  encodeTimestampIdCursor,
} from '../../domain/keyset-cursor.js';
import {
  ConflictError,
  InvariantViolationError,
  recordNotFound,
} from '../../errors/index.js';
import {
  principalData,
  type AnswerRequests,
  type RealtimeTokens,
} from './answer-events.js';
import { answerCost, type PricedModel } from './answer-cost.js';
import { EVENTS_PER_READ } from './constants.js';
import { limitRefusal, limitsApply } from './limits.js';
import {
  addConversation,
  addEvent,
  answerEnding,
  eventOfKind,
  eventsAfter,
  eventsByIds,
  runNowCards,
  eventsFrom,
  hasEventAfter,
  hasRating,
  listConversations,
  lockPerson,
  newestOfKind,
  ownedConversation,
  questionCounts,
  rejectWaitingCards,
  type ConversationRow,
  waitingCards,
  type ConversationScope,
} from './repository.js';
import {
  AskAgentrailUnavailableError,
  QUESTIONS_UNAVAILABLE,
} from './availability.js';
import { answeredCallIds, retriedQuestionIds, viewOf } from './view.js';

const CURSOR_NAMESPACE = 'conversations';

/** One person's own conversations: every call reads and writes only theirs. */
export interface AskAgentrailService {
  list(
    context: OrganizationAccessContext,
    workspaceId: string,
    query: PaginationQuery,
  ): Promise<ConversationListResponse>;
  /** A first question, in a new conversation; or a question in one. */
  ask(
    context: OrganizationAccessContext,
    workspaceId: string,
    conversationId: string | null,
    request: ConversationQuestionRequest,
  ): Promise<
    | { readonly kind: 'asked'; readonly value: ConversationQuestionResponse }
    | { readonly kind: 'limited'; readonly message: string }
  >;
  read(
    context: OrganizationAccessContext,
    workspaceId: string,
    conversationId: string,
    after: string | undefined,
  ): Promise<ConversationEventsResponse>;
  decide(
    context: OrganizationAccessContext,
    workspaceId: string,
    conversationId: string,
    cardId: string,
    request: CardDecisionRequest,
  ): Promise<CardDecisionResponse>;
  stop(
    context: OrganizationAccessContext,
    workspaceId: string,
    conversationId: string,
  ): Promise<ConversationStopResponse>;
  rate(
    context: OrganizationAccessContext,
    workspaceId: string,
    conversationId: string,
    answerId: string,
    request: AnswerRatingRequest,
  ): Promise<AnswerRatingResponse>;
  delete(
    context: OrganizationAccessContext,
    workspaceId: string,
    conversationId: string,
  ): Promise<ConversationDeletionResponse>;
  token(
    context: OrganizationAccessContext,
    workspaceId: string,
    conversationId: string,
  ): Promise<RealtimeTokenResponse>;
}

function listItem(row: ConversationRow) {
  return { id: row.id, title: row.title };
}

export function createAskAgentrailService(input: {
  readonly database: DatabaseRuntime['db'];
  readonly execution?: {
    readonly requests: AnswerRequests;
    readonly tokens: RealtimeTokens;
    /** The model used to price an answer left at a rejected card. */
    readonly pricedAs: PricedModel;
  };
  /** The application's catalog, which a conversation's cards name tools from. */
  readonly tools: readonly AgentTool[];
  readonly accessContext?: AccessContextService;
  readonly now?: () => Date;
}): AskAgentrailService {
  const {
    database,
    execution,
    accessContext = accessContextService,
    now = () => new Date(),
  } = input;

  async function scopeOf(
    context: OrganizationAccessContext,
    workspaceId: string,
  ): Promise<ConversationScope> {
    const workspace = await accessContext.requireWorkspace(
      database,
      context,
      workspaceId,
    );
    return { orgId: workspace.orgId, workspaceId: workspace.workspaceId };
  }

  /** The person's own conversation; anyone else's is answered as missing. */
  async function owned(
    context: OrganizationAccessContext,
    workspaceId: string,
    conversationId: string,
  ) {
    const scope = await scopeOf(context, workspaceId);
    const conversation = await ownedConversation(
      database,
      scope,
      context.userId,
      conversationId,
    );
    if (!conversation) throw recordNotFound('conversation');
    return { scope, conversation };
  }

  /**
   * After the commit, never inside it. A send that fails records the answer
   * failed, so the question shows Retry, and reaches the caller to be
   * reported once.
   */
  async function announce(
    scope: ConversationScope,
    conversationId: string,
    questionId: string,
    send: () => Promise<void>,
  ): Promise<void> {
    try {
      await send();
    } catch (error) {
      await addEvent(database, scope, conversationId, {
        kind: 'answer_ended',
        payload: { questionId, outcome: 'failed' },
      });
      throw error;
    }
  }

  return {
    async list(context, workspaceId, query) {
      const scope = await scopeOf(context, workspaceId);
      const cursor = decodeTimestampIdCursor(CURSOR_NAMESPACE, query.cursor);
      const rows = await listConversations(database, scope, context.userId, {
        ...(cursor ? { cursor } : {}),
        limit: query.limit + 1,
      });
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);
      return {
        availability: execution
          ? { available: true }
          : { available: false, reason: QUESTIONS_UNAVAILABLE },
        items: page.map(listItem),
        nextCursor:
          rows.length > query.limit && last
            ? encodeTimestampIdCursor(CURSOR_NAMESPACE, {
                createdAt: last.updatedAt,
                id: last.id,
              })
            : null,
      };
    },

    async ask(context, workspaceId, conversationId, request) {
      const scope = await scopeOf(context, workspaceId);
      if (!execution) {
        if (conversationId !== null)
          await owned(context, workspaceId, conversationId);
        throw new AskAgentrailUnavailableError();
      }
      const asked = await database.transaction().execute(async (tx) => {
        await lockPerson(tx, scope, context.userId);
        if (limitsApply(scope.orgId)) {
          const at = now();
          const counts = await questionCounts(tx, scope, context.userId, at);
          const refusal = limitRefusal(counts, at, request.timeZone);
          if (refusal) return { kind: 'limited' as const, message: refusal };
        }
        const conversation =
          conversationId === null
            ? await addConversation(tx, scope, context.userId, request.text)
            : await ownedConversation(
                tx,
                scope,
                context.userId,
                conversationId,
              );
        if (!conversation) throw recordNotFound('conversation');
        // A second question while an answer is written would interleave its
        // events with that answer's. One waiting on a card is not being
        // written: the question rejects the card.
        const waiting = await waitingCards(tx, scope, conversation.id);
        const newest = await newestOfKind(
          tx,
          scope,
          conversation.id,
          'question',
        );
        const ended =
          newest && (await answerEnding(tx, scope, conversation.id, newest.id));
        if (newest && waiting.length === 0 && !ended)
          throw new ConflictError(
            'An answer is still being written in this conversation. Wait for it, or press Stop.',
          );
        await rejectWaitingCards(tx, scope, conversation.id, waiting);
        // The answer left at the rejected card never runs again: its calls
        // were paid for, so its cost is recorded now, unless it already
        // ended (a run that failed after saving the card recorded its own).
        if (newest && waiting.length > 0 && !ended)
          await addEvent(tx, scope, conversation.id, {
            kind: 'cost',
            payload: answerCost(
              newest.id,
              await eventsFrom(tx, scope, conversation.id, newest.id),
              execution.pricedAs,
            ),
          });
        const question = await addEvent(tx, scope, conversation.id, {
          kind: 'question',
          payload: {
            text: request.text,
            pageContext: request.pageContext,
            ...(request.autoApprove === true ? { autoApprove: true } : {}),
          },
        });
        return {
          kind: 'asked' as const,
          conversation,
          questionId: question.id,
        };
      });
      if (asked.kind === 'limited') return asked;
      await announce(scope, asked.conversation.id, asked.questionId, () =>
        execution.requests.questionSent({
          ...scope,
          conversationId: asked.conversation.id,
          questionId: asked.questionId,
          principal: principalData(context.principal),
        }),
      );
      return {
        kind: 'asked',
        value: {
          conversation: listItem(asked.conversation),
          question: {
            kind: 'question',
            id: asked.questionId,
            text: request.text,
          },
        },
      };
    },

    async read(context, workspaceId, conversationId, after) {
      const { scope } = await owned(context, workspaceId, conversationId);
      // One more than a page, to know whether events remain after it.
      const read = await eventsAfter(
        database,
        scope,
        conversationId,
        after,
        EVENTS_PER_READ + 1,
      );
      const events = read.slice(0, EVENTS_PER_READ);
      const shown = new Map(
        events.flatMap((event) =>
          event.kind === 'question' ? [[event.id, event.payload.text]] : [],
        ),
      );
      const missing = retriedQuestionIds(events).filter((id) => !shown.has(id));
      for (const event of await eventsByIds(
        database,
        scope,
        conversationId,
        missing,
      )) {
        if (event.kind === 'question') shown.set(event.id, event.payload.text);
      }
      // A run-now card's outcome comes from its result, which can be read a
      // page after the card.
      const runCards = await runNowCards(
        database,
        scope,
        conversationId,
        answeredCallIds(events),
      );
      return {
        items: viewOf(events, shown, runCards, input.tools),
        lastEventId: events.at(-1)?.id ?? null,
        more: read.length > EVENTS_PER_READ,
      };
    },

    async decide(context, workspaceId, conversationId, cardId, request) {
      const { scope } = await owned(context, workspaceId, conversationId);
      if (!execution) throw new AskAgentrailUnavailableError();
      const decided = await database.transaction().execute(async (tx) => {
        const card = await eventOfKind(
          tx,
          scope,
          conversationId,
          'approval_card',
          cardId,
        );
        if (!card) throw recordNotFound('card');
        const question = await newestOfKind(
          tx,
          scope,
          conversationId,
          'question',
          cardId,
        );
        if (!question)
          throw new InvariantViolationError(
            'A card was saved before any question',
          );
        // A second decision breaks the one-decision-per-card index, which the
        // error translator answers "This card was already decided." (409).
        const decision = await addEvent(tx, scope, conversationId, {
          kind: 'decision',
          payload: {
            cardId,
            approved: request.approved,
            // Only an approval can turn auto-approve on.
            ...(request.approved && request.autoApprove === true
              ? { autoApprove: true }
              : {}),
          },
        });
        return { questionId: question.id, decisionId: decision.id };
      });
      await announce(scope, conversationId, decided.questionId, () =>
        execution.requests.cardDecided({
          ...scope,
          conversationId,
          decisionId: decided.decisionId,
          principal: principalData(context.principal),
        }),
      );
      return { kind: 'decision', cardId, approved: request.approved };
    },

    async stop(context, workspaceId, conversationId) {
      const { scope } = await owned(context, workspaceId, conversationId);
      const question = await newestOfKind(
        database,
        scope,
        conversationId,
        'question',
      );
      if (
        !question ||
        (await hasEventAfter(
          database,
          scope,
          conversationId,
          'answer_ended',
          question.id,
        ))
      )
        throw new ConflictError('No answer is being written.');
      await addEvent(database, scope, conversationId, {
        kind: 'stop',
        payload: { questionId: question.id },
      });
      return { questionId: question.id };
    },

    async rate(context, workspaceId, conversationId, answerId, request) {
      const { scope } = await owned(context, workspaceId, conversationId);
      const answer = await eventOfKind(
        database,
        scope,
        conversationId,
        'answer_ended',
        answerId,
      );
      if (!answer) throw recordNotFound('answer');
      // A rating cannot be changed. The person's lock makes two
      // ratings sent at once, from two tabs, check and save one at a time.
      await database.transaction().execute(async (tx) => {
        await lockPerson(tx, scope, context.userId);
        if (await hasRating(tx, scope, conversationId, answerId))
          throw new ConflictError("You've already rated this answer.");
        await addEvent(tx, scope, conversationId, {
          kind: 'rating',
          payload: { answerId, value: request.value },
        });
      });
      return { answerId, value: request.value };
    },

    async delete(context, workspaceId, conversationId) {
      const { scope } = await owned(context, workspaceId, conversationId);
      await addEvent(database, scope, conversationId, {
        kind: 'deleted',
        payload: {},
      });
      return { deletedConversationId: conversationId };
    },

    async token(context, workspaceId, conversationId) {
      await owned(context, workspaceId, conversationId);
      if (!execution) throw new AskAgentrailUnavailableError();
      return execution.tokens.token(conversationId);
    },
  };
}
