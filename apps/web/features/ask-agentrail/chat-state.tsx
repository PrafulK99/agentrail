'use client';

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { usePathname } from 'next/navigation';
import type { ConversationViewItem, PageContext } from '@agentrail/contracts';
import {
  useConversationChannel,
  type LiveAnswer,
} from '../../api/ask-agentrail/channel';
import { useAskMutation } from '../../api/ask-agentrail/mutations';
import {
  useConversationEvents,
  useConversations,
} from '../../api/ask-agentrail/queries';
import { activeSettingsDestination } from '../../components/layout/settings-navigation';
import { activeSidebarDestination } from '../../components/layout/sidebar-navigation';
import { useOrganization } from '../../lib/organization-context';
import { routes } from '../../lib/routes';
import { PageRecordContext, type PageRecord } from './page-record';

type ChatView = 'thread' | 'conversations';

interface ChatState {
  open: boolean;
  view: ChatView;
  conversationId: string | null;
  // A saved reply or card came while the window was closed.
  unseen: boolean;
  events: ReturnType<typeof useConversationEvents>;
  writing: boolean;
  canAsk: boolean;
  unavailableReason: string | null;
  live: LiveAnswer;
  asking: ReturnType<typeof useAskMutation>;
  openWindow: () => void;
  closeWindow: () => void;
  showConversations: () => void;
  showThread: () => void;
  showConversation: (conversationId: string) => void;
  // Home is showing this conversation. It survives leaving the page, and
  // New chat is what clears it.
  homeThread: boolean;
  showOnHome: (conversationId: string) => void;
  newChat: () => void;
  // The record the page is about, unless the person removed it from the
  // question.
  pageRecord: PageRecord | null;
  dropPageRecord: () => void;
  // Auto-approve in the open conversation; a new one starts with it off
  //.
  autoApprove: boolean;
  setAutoApprove: (on: boolean) => void;
  ask: (
    text: string,
    options?: {
      newConversation?: boolean;
      onAsked?: () => void;
      // Home shows the conversation on the page, so it does not dock the panel.
      dock?: boolean;
      // The record the question is about, whatever page is open: an ended
      // run-now card's Explain the result sends its run.
      record?: PageRecord;
    },
  ) => void;
}

const ChatContext = createContext<ChatState | null>(null);

/** The range a page shows, as a question from it carries it. */
type PageRange = Pick<PageContext, 'from' | 'to'>;

// Outside the product frame, a screen rendered on its own, there is no chat
// to tell.
const PageRangeContext = createContext<(range: PageRange | null) => void>(
  () => undefined,
);

/**
 * A page that shows a range tells the chat while it is open, so a question
 * asked from it is about that range.
 */
export function useChatPageRange(range: PageRange | null) {
  const setRange = useContext(PageRangeContext);
  const from = range?.from;
  const to = range?.to;
  useEffect(() => {
    setRange(
      from === undefined && to === undefined
        ? null
        : {
            ...(from === undefined ? {} : { from }),
            ...(to === undefined ? {} : { to }),
          },
    );
    return () => setRange(null);
  }, [setRange, from, to]);
}

export function useChat() {
  const chat = useContext(ChatContext);
  if (!chat) throw new Error('Ask Agentrail is used inside ChatProvider.');
  return chat;
}

// The chat's state lives above the pages, so it stays open across them, and
// Home asks through the same state the panel shows. A workspace's chat starts
// afresh: its conversations are not another's.
export function ChatProvider({ children }: { children: ReactNode }) {
  const { workspace } = useOrganization();
  return <ChatStateProvider key={workspace.id}>{children}</ChatStateProvider>;
}

function ChatStateProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<ChatView>('thread');
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [unseen, setUnseen] = useState(false);
  const [homeThread, setHomeThread] = useState(false);
  const [pageRange, setPageRange] = useState<PageRange | null>(null);
  const [onScreen, setOnScreen] = useState<PageRecord | null>(null);
  // The record the person removed from their questions; another record on
  // screen comes back.
  const [droppedId, setDroppedId] = useState<string | null>(null);
  const pageRecord =
    onScreen !== null && onScreen.id !== droppedId ? onScreen : null;
  // Each conversation keeps its own switch; the one for a conversation not
  // started yet moves to it once its first question is saved.
  const [autoByConversation, setAutoByConversation] = useState<
    ReadonlyMap<string, boolean>
  >(new Map());
  const [draftAuto, setDraftAuto] = useState(false);
  const asking = useAskMutation();
  const conversations = useConversations();
  const availability = conversations.data?.pages[0]?.availability;
  const canAsk = availability?.available === true;
  const unavailableReason =
    availability?.available === false ? availability.reason : null;
  const events = useConversationEvents(conversationId);
  const writing = answerInProgress(events.data?.items ?? []);
  // Bumped whenever the open conversation changes, so a question that was
  // already sent cannot select itself again after New chat.
  const selection = useRef(0);
  const live = useConversationChannel(conversationId, writing && canAsk, () => {
    const readingAtHome = homeThread && pathname === routes.productHome;
    if (!open && !readingAtHome) setUnseen(true);
  });

  // The switch a question is sent with: its conversation's, or for a new
  // one the switch shown before it started, unless New chat cleared it.
  function autoFor(target: string | null, fresh: boolean) {
    if (target !== null) return autoByConversation.get(target) ?? false;
    return !fresh && draftAuto;
  }

  function show(next: string | null) {
    selection.current += 1;
    setConversationId(next);
    setView('thread');
    // A refusal belongs to the conversation it was shown in. A question still
    // being sent keeps its mutation: resetting would drop its success, so the
    // conversation it starts would never open and the field it came from
    // would keep it.
    if (!asking.isPending) asking.reset();
  }

  const state: ChatState = {
    open,
    view,
    conversationId,
    unseen,
    homeThread,
    events,
    writing,
    canAsk,
    unavailableReason,
    live,
    asking,
    pageRecord,
    dropPageRecord: () => setDroppedId(onScreen?.id ?? null),
    autoApprove:
      conversationId === null
        ? draftAuto
        : (autoByConversation.get(conversationId) ?? false),
    setAutoApprove: (on) => {
      if (conversationId === null) setDraftAuto(on);
      else
        setAutoByConversation((current) =>
          new Map(current).set(conversationId, on),
        );
    },
    openWindow: () => {
      setOpen(true);
      setUnseen(false);
    },
    // The panel puts focus back on the button that opens it again.
    closeWindow: () => setOpen(false),
    showConversations: () => setView('conversations'),
    showThread: () => setView('thread'),
    showConversation: show,
    showOnHome: (conversationId: string) => {
      setHomeThread(true);
      show(conversationId);
    },
    newChat: () => {
      setHomeThread(false);
      setDraftAuto(false);
      show(null);
    },
    ask: (
      text,
      { newConversation = false, onAsked, dock = true, record } = {},
    ) => {
      if (!canAsk) return;
      if (!dock) setHomeThread(true);
      const target = newConversation ? null : conversationId;
      const auto = autoFor(target, newConversation);
      if (newConversation) show(null);
      setView('thread');
      if (dock) {
        setOpen(true);
        setUnseen(false);
      }
      const chosen = selection.current;
      asking.mutate(
        {
          ...(target ? { conversationId: target } : {}),
          text,
          pageContext: {
            // A record the person left out leaves no id in the path either.
            ...pageContextOf(
              pathname,
              onScreen !== null && pageRecord === null,
            ),
            ...pageRange,
            ...(record !== undefined
              ? { record }
              : pageRecord === null
                ? {}
                : { record: pageRecord }),
          },
          ...(auto ? { autoApprove: true } : {}),
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        },
        {
          onSuccess: (response) => {
            // New chat, or another conversation, won while this was sending.
            if (selection.current !== chosen) return;
            if (target === null && auto)
              setAutoByConversation((current) =>
                new Map(current).set(response.conversation.id, true),
              );
            if (target === null) setDraftAuto(false);
            setConversationId(response.conversation.id);
            onAsked?.();
          },
        },
      );
    },
  };

  return (
    <ChatContext value={state}>
      <PageRangeContext value={setPageRange}>
        <PageRecordContext value={setOnScreen}>{children}</PageRecordContext>
      </PageRangeContext>
    </ChatContext>
  );
}

// The page the question is asked from, named as its breadcrumb names it.
// With its record left out, the path is the section's own, so a
// run's or a scan's id does not reach the chat through it.
function pageContextOf(pathname: string, recordLeftOut: boolean): PageContext {
  const destination =
    activeSettingsDestination(pathname) ?? activeSidebarDestination(pathname);
  return {
    label: destination.label,
    path: recordLeftOut ? destination.href : pathname,
  };
}

/**
 * Whether the newest question's answer is still being written: it has not
 * ended, and is not waiting on a card. A decided card's run goes on writing.
 */
export function answerInProgress(items: readonly ConversationViewItem[]) {
  const lastQuestion = items.findLastIndex((item) => item.kind === 'question');
  if (lastQuestion < 0) return false;
  const since = items.slice(lastQuestion + 1);
  if (since.some((item) => item.kind === 'ended')) return false;
  const decided = new Set(
    since.flatMap((item) => (item.kind === 'decision' ? [item.cardId] : [])),
  );
  return !since.some((item) => item.kind === 'card' && !decided.has(item.id));
}
