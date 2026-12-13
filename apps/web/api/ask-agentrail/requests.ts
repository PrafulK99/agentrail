import {
  answerRatingResponseSchema,
  cardDecisionResponseSchema,
  conversationDeletionResponseSchema,
  conversationEventsResponseSchema,
  conversationListResponseSchema,
  conversationQuestionResponseSchema,
  conversationStopResponseSchema,
  realtimeTokenResponseSchema,
  type AnswerRating,
  type ConversationQuestionRequest,
} from '@agentrail/contracts';
import type { Api } from '../client';

function basePath(workspaceId: string) {
  return `/v1/workspaces/${encodeURIComponent(workspaceId)}/ask-agentrail/conversations`;
}

function conversationPath(workspaceId: string, conversationId: string) {
  return `${basePath(workspaceId)}/${encodeURIComponent(conversationId)}`;
}

export const listConversations = (
  api: Api,
  workspaceId: string,
  limit: number,
  cursor: string,
  signal: AbortSignal,
) => {
  const query = new URLSearchParams({ limit: String(limit) });
  if (cursor) query.set('cursor', cursor);
  return api(
    `${basePath(workspaceId)}?${query.toString()}`,
    conversationListResponseSchema,
    { signal },
  );
};

export const startConversation = (
  api: Api,
  workspaceId: string,
  input: ConversationQuestionRequest,
) =>
  api(basePath(workspaceId), conversationQuestionResponseSchema, {
    method: 'POST',
    body: input,
  });

export const askInConversation = (
  api: Api,
  workspaceId: string,
  conversationId: string,
  input: ConversationQuestionRequest,
) =>
  api(
    `${conversationPath(workspaceId, conversationId)}/questions`,
    conversationQuestionResponseSchema,
    { method: 'POST', body: input },
  );

// The view of the events after `after`, or of all of them.
export const getConversationEvents = (
  api: Api,
  workspaceId: string,
  conversationId: string,
  after: string | null,
  signal: AbortSignal,
) => {
  const query = after ? `?${new URLSearchParams({ after }).toString()}` : '';
  return api(
    `${conversationPath(workspaceId, conversationId)}/events${query}`,
    conversationEventsResponseSchema,
    { signal },
  );
};

export const decideCard = (
  api: Api,
  workspaceId: string,
  conversationId: string,
  cardId: string,
  approved: boolean,
  // Approve and turn on auto-approve for the conversation.
  autoApprove: boolean,
) =>
  api(
    `${conversationPath(workspaceId, conversationId)}/cards/${encodeURIComponent(cardId)}/decision`,
    cardDecisionResponseSchema,
    {
      method: 'POST',
      body: { approved, ...(autoApprove ? { autoApprove: true } : {}) },
    },
  );

export const stopAnswer = (
  api: Api,
  workspaceId: string,
  conversationId: string,
) =>
  api(
    `${conversationPath(workspaceId, conversationId)}/stop`,
    conversationStopResponseSchema,
    { method: 'POST' },
  );

export const rateAnswer = (
  api: Api,
  workspaceId: string,
  conversationId: string,
  answerId: string,
  value: AnswerRating,
) =>
  api(
    `${conversationPath(workspaceId, conversationId)}/answers/${encodeURIComponent(answerId)}/rating`,
    answerRatingResponseSchema,
    { method: 'POST', body: { value } },
  );

export const deleteConversation = (
  api: Api,
  workspaceId: string,
  conversationId: string,
) =>
  api(
    conversationPath(workspaceId, conversationId),
    conversationDeletionResponseSchema,
    { method: 'DELETE' },
  );

export const getRealtimeToken = (
  api: Api,
  workspaceId: string,
  conversationId: string,
) =>
  api(
    `${conversationPath(workspaceId, conversationId)}/realtime-token`,
    realtimeTokenResponseSchema,
    { method: 'POST' },
  );
