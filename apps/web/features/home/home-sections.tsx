'use client';

import { Button } from '@agentrail/ui/components/button';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { History, Sparkles } from 'lucide-react';
import Link from 'next/link';
import { useConversations } from '../../api/ask-agentrail/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { RequestError } from '../../components/feedback/request-error';
import { homeCopy } from './copy';
import { askSuggestions, type AskSuggestion, type QuickAction } from './model';

export function QuickActions({ actions }: { actions: readonly QuickAction[] }) {
  return (
    <nav aria-label={homeCopy.quickActions}>
      <ul className="flex flex-wrap gap-1.5">
        {actions.map((action) => (
          <li key={action.href}>
            <Button asChild variant="outline" size="sm">
              <Link href={action.href}>
                <action.icon aria-hidden="true" className="size-[13px]" />
                {action.label}
              </Link>
            </Button>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export function AskCards({
  onUseSuggestion,
  onContinue,
}: {
  onUseSuggestion: (suggestion: AskSuggestion) => void;
  onContinue: (conversationId: string) => void;
}) {
  return (
    <section aria-labelledby="home-ask" className="flex flex-col gap-3">
      <h2
        id="home-ask"
        className="flex items-center gap-1.5 text-[12px] font-medium text-muted-foreground"
      >
        <Sparkles aria-hidden="true" className="size-[13px]" />
        {homeCopy.ask.title}
      </h2>
      <ContinueConversation onOpen={onContinue} />
      <ul className="grid grid-cols-2 gap-x-6 gap-y-2">
        {askSuggestions.map((suggestion) => (
          <li key={suggestion.text}>
            <button
              type="button"
              onClick={() => onUseSuggestion(suggestion)}
              className="flex h-full w-full items-start gap-3 rounded-md px-3 py-3 text-left transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              <suggestion.icon
                aria-hidden="true"
                className="mt-0.5 size-4 shrink-0 text-muted-foreground"
              />
              <span className="flex flex-col gap-1">
                <span className="text-sm font-medium">{suggestion.text}</span>
                <span className="text-xs leading-5 text-muted-foreground">
                  {suggestion.description}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

// The person's most recently active conversation, opened on the page
//. Nothing shows when they have none.
function ContinueConversation({
  onOpen,
}: {
  onOpen: (conversationId: string) => void;
}) {
  const conversations = useConversations();

  if (conversations.isPending)
    return (
      <div role="status">
        <span className="sr-only">{homeCopy.continue.loading}</span>
        <Skeleton aria-hidden="true" className="h-[52px] rounded-[4px]" />
      </div>
    );

  if (hasBlockingQueryError(conversations))
    return (
      <RequestError
        error={conversations.error}
        retry={() => void conversations.refetch()}
      />
    );

  const last = conversations.data?.pages[0]?.items[0];
  if (last === undefined) return null;
  return (
    <button
      type="button"
      onClick={() => onOpen(last.id)}
      className="flex h-[52px] w-full items-center gap-3 rounded-[4px] border border-[var(--color-border-subtle)] bg-card px-[18px] text-left transition-colors hover:border-[var(--color-border-strong)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      <History
        aria-hidden="true"
        className="size-4 shrink-0 text-muted-foreground"
      />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-[12.5px] leading-[18px] text-muted-foreground">
          {homeCopy.continue.label}
        </span>
        <span className="truncate text-[14px] leading-5 font-medium text-foreground">
          {last.title}
        </span>
      </span>
    </button>
  );
}
