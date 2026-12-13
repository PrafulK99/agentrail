'use client';

import {
  skipToken,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import type { ConversationEventsResponse } from '@agentrail/contracts';
import { useWorkspaceScope } from '../workspace-scope';
import { askAgentrailKeys } from './keys';
import { getConversationEvents, listConversations } from './requests';

const CONVERSATION_PAGE_SIZE = 50;

// The person's conversations, most recently active first.
export function useConversations() {
  const { api, scope, enabled } = useWorkspaceScope();
  return useInfiniteQuery({
    queryKey: askAgentrailKeys.conversations(scope),
    enabled,
    initialPageParam: '',
    queryFn: ({ pageParam, signal }) =>
      listConversations(
        api,
        scope.workspaceId,
        CONVERSATION_PAGE_SIZE,
        pageParam,
        signal,
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
}

// One conversation as the browser shows it. Events are only ever added, so
// each read asks for those after the last one held and adds their items; a
// read returns a page of events, so it reads on until none remain.
export function useConversationEvents(conversationId: string | null) {
  const { api, scope, enabled } = useWorkspaceScope();
  const cache = useQueryClient();
  const queryKey = askAgentrailKeys.events(scope, conversationId ?? '');
  return useQuery({
    queryKey,
    enabled,
    queryFn:
      conversationId === null
        ? skipToken
        : async ({ signal }) => {
            const held =
              cache.getQueryData<ConversationEventsResponse>(queryKey);
            let items = held?.items ?? [];
            let lastEventId = held?.lastEventId ?? null;
            for (;;) {
              const page = await getConversationEvents(
                api,
                scope.workspaceId,
                conversationId,
                lastEventId,
                signal,
              );
              items = [...items, ...page.items];
              lastEventId = page.lastEventId ?? lastEventId;
              if (!page.more) return { items, lastEventId, more: false };
            }
          },
  });
}
