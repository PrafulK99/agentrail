'use client';

import { useEffect, useEffectEvent, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { subscribe } from 'inngest/realtime';
import {
  liveSavedSchema,
  liveStatusSchema,
  liveTextSchema,
  type ConversationEventsResponse,
  type ConversationViewItem,
} from '@agentrail/contracts';
import { useWorkspaceScope } from '../workspace-scope';
import { askAgentrailKeys } from './keys';
import { getRealtimeToken } from './requests';

/** What the open answer has streamed that is not saved yet. */
export interface LiveAnswer {
  text: string;
  // The tool area the chat is looking at, which the window words itself.
  area: string | null;
  error: unknown;
}

interface HeldAnswer extends LiveAnswer {
  conversationId: string | null;
}

const NOTHING_LIVE: LiveAnswer = { text: '', area: null, error: null };

/** Whether the newest question's answer ended after a change was approved. */
function endedAfterChange(items: readonly ConversationViewItem[]) {
  const since = items.slice(
    items.findLastIndex((item) => item.kind === 'question') + 1,
  );
  return (
    since.some((item) => item.kind === 'ended') &&
    since.some((item) => item.kind === 'decision' && item.approved)
  );
}

/**
 * Joins the conversation's live channel while an answer is written there
 * (lld §7, publish–subscribe: the database is the record, the channel only
 * shows an answer as it is written). Text pieces add to the live answer;
 * `saved` reads the saved events on, then drops the live text the saved
 * reply replaces.
 */
export function useConversationChannel(
  conversationId: string | null,
  writing: boolean,
  onSaved: () => void,
): LiveAnswer {
  const { api, scope } = useWorkspaceScope();
  const cache = useQueryClient();
  const [held, setHeld] = useState<HeldAnswer>({
    ...NOTHING_LIVE,
    conversationId,
  });

  const readSaved = useEffectEvent((id: string) =>
    cache.invalidateQueries({ queryKey: askAgentrailKeys.events(scope, id) }),
  );
  const tokenFor = useEffectEvent((id: string) =>
    getRealtimeToken(api, scope.workspaceId, id),
  );
  const notifySaved = useEffectEvent(onSaved);
  // An approved change altered the workspace: the page behind the window
  // reads its data again. Every workspace key starts with its feature, then
  // the user, organization and workspace.
  const refreshAfterChange = useEffectEvent((id: string) => {
    const held = cache.getQueryData<ConversationEventsResponse>(
      askAgentrailKeys.events(scope, id),
    );
    if (!held || !endedAfterChange(held.items)) return;
    const { userId, orgId, workspaceId } = scope;
    return cache.invalidateQueries({
      predicate: ({ queryKey: [feature, ...rest] }) =>
        feature !== askAgentrailKeys.all(scope)[0] &&
        rest[0] === userId &&
        rest[1] === orgId &&
        rest[2] === workspaceId,
    });
  });

  useEffect(() => {
    if (conversationId === null || !writing) return;
    const id = conversationId;
    let closed = false;
    // Read through a call: the cleanup sets it while `join` awaits.
    const isClosed = () => closed;
    let subscription: { close: (reason?: string) => void } | undefined;
    // This subscription's own answer so far; the state shows a copy of it.
    let text = '';
    let area: string | null = null;
    const show = (error: unknown = null) =>
      setHeld({ conversationId: id, text, area, error });

    async function join() {
      const { token, apiBaseUrl } = await tokenFor(id);
      if (isClosed()) return;
      show();
      const stream = await subscribe({
        key: token,
        channel: `ask-agentrail:${id}`,
        topics: ['text', 'status', 'saved'],
        ...(apiBaseUrl ? { apiBaseUrl } : {}),
      });
      subscription = stream;
      if (isClosed()) {
        stream.close();
        return;
      }
      // The channel keeps no history: what was saved before it joined is
      // read now, or a reply that ended in between would never show.
      await readSaved(id);
      const reader = stream.getReader();
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        const message = next.value;
        // Only `data` messages carry what the job publishes; the others mark
        // the run's own life.
        if (message.kind !== 'data') continue;
        if (message.topic === 'text') {
          text += liveTextSchema.parse(message.data).piece;
          area = null;
        } else if (message.topic === 'status') {
          area = liveStatusSchema.parse(message.data).area;
        } else {
          liveSavedSchema.parse(message.data);
          // The saved reply replaces the live text, once it is read: until
          // then the live text stays, so nothing flickers away. Messages
          // that come meanwhile wait in the stream.
          await readSaved(id);
          text = '';
          notifySaved();
          await refreshAfterChange(id);
        }
        show();
      }
      // The connection dropped without being closed here: join again, which
      // reads what was saved meanwhile.
      if (!isClosed()) await join();
    }

    // Once the window has let go of this answer, a failure has nowhere to
    // show and the next join starts afresh.
    join().catch((error: unknown) => {
      if (!isClosed()) show(error);
    });
    return () => {
      closed = true;
      subscription?.close();
    };
  }, [conversationId, writing]);

  if (!writing || held.conversationId !== conversationId) return NOTHING_LIVE;
  return held;
}
