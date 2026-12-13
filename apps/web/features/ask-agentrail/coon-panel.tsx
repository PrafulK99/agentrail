'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ChevronLeft,
  History,
  MessageSquare,
  PenLine,
  RefreshCw,
  Search,
  SquarePen,
  Swords,
  Trash2,
  TriangleAlert,
  X,
  type LucideIcon,
} from 'lucide-react';
import type { ConversationListItem } from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { EmptyState } from '@agentrail/ui/components/empty-state';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@agentrail/ui/components/tooltip';
import { cn } from '@agentrail/ui/lib/utils';
import { useDeleteConversationMutation } from '../../api/ask-agentrail/mutations';
import { useConversations } from '../../api/ask-agentrail/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import { RequestError } from '../../components/feedback/request-error';
import { writeErrorMessage } from '../../lib/api-error-message';
import { useChat } from './chat-state';
import {
  askAgentrailCopy as copy,
  readyMadeQuestions,
  type ReadyMadeQuestion,
} from './copy';
import { greetingFor, titlesMatching } from './model';

// How many of the person's conversations the start lists.
const RECENT_COUNT = 3;

const questionMarks: readonly {
  id: ReadyMadeQuestion;
  icon: LucideIcon;
  well: string;
}[] = [
  {
    id: 'standing',
    icon: Swords,
    well: 'bg-[var(--tone-error-bg)] text-[var(--tone-error-ink)]',
  },
  {
    id: 'changes',
    icon: RefreshCw,
    well: 'bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]',
  },
  {
    id: 'prompt',
    icon: PenLine,
    well: 'bg-[var(--tone-info-bg)] text-[var(--tone-info-ink)]',
  },
  {
    id: 'failure',
    icon: TriangleAlert,
    well: 'bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]',
  },
];

function IconButton({
  label,
  side = 'bottom',
  pressed,
  onClick,
  children,
}: {
  label: string;
  side?: 'bottom' | 'left';
  // Set for a button that toggles a view.
  pressed?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          aria-pressed={pressed}
          onClick={onClick}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side={side} className="hidden min-[1024px]:inline-flex">
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

// History toggles, so the button keeps focus as the view behind it changes.
export function CoonHeader() {
  const chat = useChat();
  const listing = chat.view === 'conversations';
  return (
    <header className="flex h-14 shrink-0 items-center gap-2 border-b border-[var(--color-border-subtle)] pr-2 pl-5">
      <div className="min-w-0 flex-1">
        <p className="text-sm leading-[18px] font-semibold text-foreground">
          {copy.name}
        </p>
        <p className="text-xs leading-4 text-[var(--color-text-tertiary)]">
          {copy.readsWorkspace}
        </p>
      </div>
      <IconButton
        label={copy.history}
        pressed={listing}
        onClick={listing ? chat.showThread : chat.showConversations}
      >
        <History aria-hidden="true" strokeWidth={1.8} />
      </IconButton>
      <IconButton label={copy.newChat} onClick={chat.newChat}>
        <SquarePen aria-hidden="true" strokeWidth={1.8} />
      </IconButton>
      <IconButton label={copy.close} onClick={chat.closeWindow}>
        <X aria-hidden="true" strokeWidth={1.8} />
      </IconButton>
    </header>
  );
}

/** The panel with no conversation open: the questions, then recent chats. */
export function CoonHome() {
  const chat = useChat();
  const [hour] = useState(() => new Date().getHours());
  return (
    <div className="flex min-h-full flex-col justify-end px-3 pt-8 pb-3">
      <div className="px-2">
        <h2 className="text-headline font-semibold text-foreground">
          {copy[greetingFor(hour)]}
        </h2>
        <p className="mt-0 text-[13px] leading-5 text-[var(--color-text-tertiary)]">
          {copy.intro}
        </p>
        <p className="mt-6 text-xs font-medium text-[var(--color-text-tertiary)]">
          {copy.suggested}
        </p>
      </div>
      <ul className="mt-1">
        {questionMarks.map(({ id, icon: Icon, well }) => {
          const question = readyMadeQuestions[id];
          return (
            <li key={id}>
              <button
                type="button"
                disabled={chat.asking.isPending || !chat.canAsk}
                className="flex h-[34px] w-full items-center gap-2.5 rounded-md px-2 text-left text-[13px] font-medium text-foreground hover:bg-[var(--color-bg-subtle)] focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-60"
                onClick={() => chat.ask(question.text)}
              >
                <span
                  className={cn(
                    'flex size-[22px] shrink-0 items-center justify-center rounded-md',
                    well,
                  )}
                >
                  <Icon
                    className="size-3"
                    aria-hidden="true"
                    strokeWidth={1.8}
                  />
                </span>
                {question.text}
              </button>
            </li>
          );
        })}
      </ul>
      <RecentChats />
    </div>
  );
}

function RecentChats() {
  const chat = useChat();
  const conversations = useConversations();

  if (conversations.isPending)
    return (
      <div role="status" className="mt-4 flex flex-col gap-2 px-2">
        <span className="sr-only">{copy.loadingHistory}</span>
        {Array.from({ length: RECENT_COUNT }, (_, row) => (
          <Skeleton key={row} aria-hidden="true" className="h-5 w-4/5" />
        ))}
      </div>
    );

  if (hasBlockingQueryError(conversations))
    return (
      <div className="mt-4 px-2">
        <RequestError
          error={conversations.error}
          retry={() => void conversations.refetch()}
        />
      </div>
    );

  const recent = (conversations.data?.pages[0]?.items ?? []).slice(
    0,
    RECENT_COUNT,
  );
  if (recent.length === 0) return null;
  return (
    <div className="mt-4">
      <div className="flex items-center justify-between px-2">
        <p className="text-xs font-medium text-[var(--color-text-tertiary)]">
          {copy.recent}
        </p>
        <button
          type="button"
          className="text-xs font-medium text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring"
          onClick={chat.showConversations}
        >
          {copy.seeAll}
        </button>
      </div>
      <ul className="mt-1">
        {recent.map((conversation) => (
          <li key={conversation.id}>
            <button
              type="button"
              className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left hover:bg-[var(--color-bg-subtle)] focus-visible:outline-2 focus-visible:outline-ring"
              onClick={() => chat.showConversation(conversation.id)}
            >
              <MessageSquare
                className="size-3.5 shrink-0 text-[var(--color-text-tertiary)]"
                aria-hidden="true"
                strokeWidth={1.8}
              />
              <span className="min-w-0 flex-1 truncate text-[13px] text-[var(--color-text-label)]">
                {conversation.title}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

// The person's conversations, most recently active first. The
// search reads the titles already loaded; Show more loads older ones.
export function CoonHistory() {
  const chat = useChat();
  const conversations = useConversations();
  const searchRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const trimmed = query.trim();

  // The button that opened History may be gone with the view it was in, so
  // focus starts here rather than falling back to the page.
  useEffect(() => {
    searchRef.current?.focus();
  }, []);

  return (
    <div className="px-3 pt-3 pb-4">
      <div className="flex h-8 items-center gap-1 px-1">
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded-md py-1 pr-2 text-sm font-semibold text-foreground hover:bg-[var(--color-bg-subtle)] focus-visible:outline-2 focus-visible:outline-ring"
          onClick={chat.showThread}
        >
          <ChevronLeft className="size-3.5" aria-hidden="true" />
          <span className="sr-only">{copy.back}, </span>
          {copy.history}
        </button>
      </div>
      <label className="mt-2.5 flex h-9 items-center gap-2 rounded-md border border-[var(--color-border-button)] bg-background px-3 focus-within:border-foreground">
        <Search
          className="size-3.5 shrink-0 text-[var(--color-text-tertiary)]"
          aria-hidden="true"
        />
        <input
          ref={searchRef}
          value={query}
          placeholder={copy.search}
          aria-label={copy.search}
          className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-[var(--color-text-tertiary)]"
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      {conversations.isPending ? (
        <div role="status" className="mt-4 flex flex-col gap-3 px-2">
          <span className="sr-only">{copy.loadingHistory}</span>
          {[0, 1, 2, 3].map((row) => (
            <Skeleton key={row} aria-hidden="true" className="h-5 w-4/5" />
          ))}
        </div>
      ) : hasBlockingQueryError(conversations) ? (
        <div className="mt-4">
          <RequestError
            error={conversations.error}
            retry={() => void conversations.refetch()}
          />
        </div>
      ) : (
        <HistoryList
          rows={conversations.data?.pages.flatMap((page) => page.items) ?? []}
          query={trimmed}
          more={conversations.hasNextPage}
          loadingMore={conversations.isFetchingNextPage}
          onMore={() => void conversations.fetchNextPage()}
        />
      )}
    </div>
  );
}

function HistoryList({
  rows,
  query,
  more,
  loadingMore,
  onMore,
}: {
  rows: readonly ConversationListItem[];
  query: string;
  more: boolean;
  loadingMore: boolean;
  onMore: () => void;
}) {
  const matched = titlesMatching(rows, query);
  return (
    <>
      {matched.length === 0 ? (
        <EmptyState
          className="px-4 py-12"
          illustration={<RaccoonIllustration />}
          title={query.length > 0 ? copy.noMatch(query) : copy.emptyHistory}
          description={
            query.length > 0 ? copy.noMatchDetail : copy.emptyHistoryDetail
          }
        />
      ) : (
        <ul aria-label={copy.history} className="mt-4">
          {matched.map((conversation) => (
            <HistoryRow key={conversation.id} conversation={conversation} />
          ))}
        </ul>
      )}
      {more ? (
        <Button
          size="sm"
          variant="ghost"
          className="mx-auto mt-2 flex"
          disabled={loadingMore}
          onClick={onMore}
        >
          {copy.showMore}
        </Button>
      ) : null}
    </>
  );
}

// Delete shows on hover and asks once.
function HistoryRow({ conversation }: { conversation: ConversationListItem }) {
  const chat = useChat();
  const remove = useDeleteConversationMutation();
  const [confirming, setConfirming] = useState(false);

  if (confirming)
    return (
      <li className="flex flex-col gap-2 rounded-md border border-[var(--color-border-subtle)] bg-card px-2 py-2">
        <p className="truncate text-[13px] font-semibold text-foreground">
          {copy.confirmDelete}
        </p>
        <p className="truncate text-xs text-[var(--color-text-tertiary)]">
          {conversation.title}
        </p>
        {remove.isError ? (
          <p role="alert" className="text-xs text-[var(--color-text-danger)]">
            {writeErrorMessage(remove.error)}
          </p>
        ) : null}
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="destructive"
            disabled={remove.isPending}
            onClick={() =>
              remove.mutate(conversation.id, {
                // The list stays on screen; a deleted open conversation is no
                // longer the one a question goes to.
                onSuccess: () => {
                  if (chat.conversationId !== conversation.id) return;
                  chat.newChat();
                  chat.showConversations();
                },
              })
            }
          >
            {copy.delete}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={remove.isPending}
            onClick={() => setConfirming(false)}
          >
            {copy.cancel}
          </Button>
        </div>
      </li>
    );

  return (
    <li className="group/chat relative">
      <button
        type="button"
        aria-current={
          chat.conversationId === conversation.id ? 'true' : undefined
        }
        className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 pr-9 text-left hover:bg-[var(--color-bg-subtle)] focus-visible:outline-2 focus-visible:outline-ring aria-[current]:bg-[var(--color-bg-subtle)]"
        onClick={() => chat.showConversation(conversation.id)}
      >
        <MessageSquare
          className="size-3.5 shrink-0 text-[var(--color-text-tertiary)]"
          aria-hidden="true"
          strokeWidth={1.8}
        />
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">
          {conversation.title}
        </span>
      </button>
      <button
        type="button"
        aria-label={copy.deleteChat(conversation.title)}
        onClick={() => setConfirming(true)}
        className="absolute top-1/2 right-1 flex size-7 -translate-y-1/2 items-center justify-center rounded-md text-[var(--color-text-danger-strong)] opacity-0 transition-opacity duration-150 group-hover/chat:opacity-100 hover:bg-[var(--tone-error-bg)] focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-ring motion-reduce:transition-none"
      >
        <Trash2 aria-hidden="true" className="size-3.5" />
      </button>
    </li>
  );
}
