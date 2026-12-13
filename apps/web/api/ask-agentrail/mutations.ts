'use client';

import type {
  AnswerRating,
  ConversationQuestionRequest,
} from '@agentrail/contracts';
import { useWorkspaceScope } from '../workspace-scope';
import { useWorkspaceWrite } from '../workspace-write';
import { askAgentrailKeys } from './keys';
import {
  askInConversation,
  decideCard,
  deleteConversation,
  rateAnswer,
  startConversation,
  stopAnswer,
} from './requests';

export interface AskInput extends ConversationQuestionRequest {
  // Absent to start a new conversation with the question.
  conversationId?: string;
}

// A question adds an event to its conversation and moves it to the top of
// the list. A new conversation's id is not known until the answer comes, so
// every conversation's view is read on; each read asks only for new events.
export function useAskMutation() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    ({ conversationId, ...input }: AskInput) =>
      conversationId
        ? askInConversation(api, scope.workspaceId, conversationId, input)
        : startConversation(api, scope.workspaceId, input),
    [askAgentrailKeys.all(scope)],
  );
}

export function useDecideCardMutation(conversationId: string) {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    ({
      cardId,
      approved,
      autoApprove = false,
    }: {
      cardId: string;
      approved: boolean;
      autoApprove?: boolean;
    }) =>
      decideCard(
        api,
        scope.workspaceId,
        conversationId,
        cardId,
        approved,
        autoApprove,
      ),
    [askAgentrailKeys.events(scope, conversationId)],
  );
}

export function useStopMutation(conversationId: string) {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    () => stopAnswer(api, scope.workspaceId, conversationId),
    [askAgentrailKeys.events(scope, conversationId)],
  );
}

export function useRateMutation(conversationId: string) {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    ({ answerId, value }: { answerId: string; value: AnswerRating }) =>
      rateAnswer(api, scope.workspaceId, conversationId, answerId, value),
    [askAgentrailKeys.events(scope, conversationId)],
  );
}

export function useDeleteConversationMutation() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    (conversationId: string) =>
      deleteConversation(api, scope.workspaceId, conversationId),
    [askAgentrailKeys.conversations(scope)],
  );
}
