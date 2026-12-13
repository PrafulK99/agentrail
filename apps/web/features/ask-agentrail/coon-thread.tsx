'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { Copy, RotateCcw, ThumbsDown, ThumbsUp } from 'lucide-react';
import type { AnswerRating, ConversationViewItem } from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { Markdown } from '@agentrail/ui/components/markdown';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { toast } from '@agentrail/ui/components/sonner';
import { useRateMutation } from '../../api/ask-agentrail/mutations';
import { hasBlockingQueryError } from '../../api/query-state';
import { RequestError } from '../../components/feedback/request-error';
import { writeErrorMessage } from '../../lib/api-error-message';
import { ApprovalCard, ChangeCard } from './approval-card';
import type { CardRun } from './run-follow';
import { ChartCard } from './chart-card';
import { useChat } from './chat-state';
import { askAgentrailCopy as copy } from './copy';
import { CoonHome } from './coon-panel';

type Ended = Extract<ConversationViewItem, { kind: 'ended' }>;

// An app path opens in this tab through the router, so the panel, which
// lives above the pages, stays open on the page it links.
function appLink(href: string, children: ReactNode) {
  return <Link href={href}>{children}</Link>;
}

const answerClassName = 'text-sm leading-[22px] text-[var(--color-text-label)]';

/**
 * The open conversation; the question being sent before its conversation
 * exists; or, with neither, the panel's start.
 */
export function CoonThread() {
  const chat = useChat();
  const asked = chat.asking.isPending ? chat.asking.variables : undefined;
  // The question being sent, shown in the conversation it was sent to until
  // the conversation's own read holds it.
  const sending =
    asked && (asked.conversationId ?? null) === chat.conversationId
      ? asked.text
      : null;

  if (chat.conversationId !== null)
    return (
      <ConversationThread
        conversationId={chat.conversationId}
        sending={sending}
      />
    );
  if (sending !== null)
    return (
      <ol aria-label={copy.thread} className="flex flex-col px-4 py-4">
        <li className="flex flex-col">
          <Question text={sending} />
        </li>
      </ol>
    );
  return <CoonHome />;
}

function ConversationThread({
  conversationId,
  sending,
}: {
  conversationId: string;
  sending: string | null;
}) {
  const chat = useChat();
  const endRef = useRef<HTMLDivElement>(null);
  const items = chat.events.data?.items ?? [];

  // Every new item, and every piece of the live answer, shows the latest.
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [items.length, chat.live.text, sending]);

  if (chat.events.isPending)
    return (
      <div role="status" className="flex flex-col gap-4 px-4 py-4">
        <span className="sr-only">{copy.loadingThread}</span>
        <Skeleton aria-hidden="true" className="h-9 w-3/5 self-end" />
        <Skeleton aria-hidden="true" className="h-4 w-4/5" />
        <Skeleton aria-hidden="true" className="h-4 w-3/5" />
      </div>
    );

  if (hasBlockingQueryError(chat.events))
    return (
      <div className="px-4 py-4">
        <RequestError
          error={chat.events.error}
          retry={() => void chat.events.refetch()}
        />
      </div>
    );

  return (
    <>
      <ol aria-label={copy.thread} className="flex flex-col gap-4 px-4 py-4">
        {threadRows(items, conversationId)}
        {sending === null ? null : (
          <li className="flex flex-col">
            <Question text={sending} />
          </li>
        )}
        {chat.writing ? (
          <li className="flex flex-col gap-2">
            {chat.live.text ? (
              <Markdown
                className={answerClassName}
                localLink={appLink}
                streaming
              >
                {chat.live.text}
              </Markdown>
            ) : null}
            {chat.live.area ? (
              <StatusLine>{copy.lookingAt(chat.live.area)}</StatusLine>
            ) : chat.live.text ? null : (
              <StatusLine>{copy.writing}</StatusLine>
            )}
            {chat.live.error ? <RequestError error={chat.live.error} /> : null}
          </li>
        ) : null}
      </ol>
      <div ref={endRef} aria-hidden="true" />
    </>
  );
}

/**
 * The saved items as the thread shows them. A card shows how it was decided
 * and an answer's end how it was rated, both read from later items; an
 * answer's words run from its question to its end, which Copy takes.
 */
function threadRows(
  items: readonly ConversationViewItem[],
  conversationId: string,
): ReactNode[] {
  const decisions = new Map<string, boolean>();
  const ratings = new Map<string, AnswerRating>();
  const runs = new Map<string, CardRun>();
  for (const item of items) {
    if (item.kind === 'decision') decisions.set(item.cardId, item.approved);
    if (item.kind === 'card_run') runs.set(item.cardId, item.run);
    if (item.kind === 'rating') ratings.set(item.answerId, item.value);
  }

  const rows: ReactNode[] = [];
  let written: string[] = [];
  for (const item of items) {
    switch (item.kind) {
      case 'question':
        written = [];
        rows.push(
          <li key={item.id} className="flex flex-col">
            <Question text={item.text} />
          </li>,
        );
        break;
      case 'answer_text':
        written.push(item.text);
        rows.push(
          <li key={item.id}>
            <Markdown className={answerClassName} localLink={appLink}>
              {item.text}
            </Markdown>
          </li>,
        );
        break;
      case 'chart':
        rows.push(
          <li key={item.id}>
            <ChartCard chart={item.chart} link={appLink} />
          </li>,
        );
        break;
      case 'card':
        rows.push(
          <li key={item.id}>
            <ApprovalCard
              conversationId={conversationId}
              card={item}
              approved={decisions.get(item.id)}
              run={runs.get(item.id)}
            />
          </li>,
        );
        break;
      case 'ended':
        rows.push(
          <li key={item.id}>
            <AnswerEnd
              conversationId={conversationId}
              ended={item}
              text={written.join('\n\n')}
              rating={ratings.get(item.id)}
            />
          </li>,
        );
        break;
      case 'change':
        rows.push(
          <li key={item.id}>
            <ChangeCard change={item} />
          </li>,
        );
        break;
      case 'decision':
      case 'card_run':
      case 'rating':
        break;
    }
  }

  return rows;
}

function Question({ text }: { text: string }) {
  return (
    <p className="ml-auto w-fit max-w-[85%] rounded-md border border-foreground/10 bg-[var(--color-bg-soft)] px-3 py-2.5 text-sm leading-5 break-words whitespace-pre-wrap text-foreground">
      {text}
    </p>
  );
}

function StatusLine({ children }: { children: ReactNode }) {
  return (
    <p
      role="status"
      className="text-[13px] text-[var(--color-text-tertiary)] motion-safe:animate-pulse"
    >
      {children}
    </p>
  );
}

function AnswerEnd({
  conversationId,
  ended,
  text,
  rating,
}: {
  conversationId: string;
  ended: Ended;
  text: string;
  rating: AnswerRating | undefined;
}) {
  const chat = useChat();
  if (ended.outcome === 'stopped')
    return (
      <p className="text-xs text-[var(--color-text-tertiary)]">
        {copy.stopped}
      </p>
    );
  if (ended.outcome === 'failed') {
    const retryText = ended.retryText;
    return (
      <div className="flex items-center gap-3">
        <p className="text-[13px] text-[var(--color-text-danger)]">
          {copy.failed}
        </p>
        {retryText === undefined ? null : (
          <Button
            size="sm"
            variant="outline"
            disabled={chat.asking.isPending || !chat.canAsk}
            onClick={() => chat.ask(retryText)}
          >
            <RotateCcw aria-hidden="true" />
            {copy.retry}
          </Button>
        )}
      </div>
    );
  }
  return (
    <div className="flex items-center gap-2">
      <Thumbs
        conversationId={conversationId}
        answerId={ended.id}
        rating={rating}
      />
      {text.length > 0 ? <CopyAnswer text={text} /> : null}
    </div>
  );
}

function CopyAnswer({ text }: { text: string }) {
  return (
    <button
      type="button"
      className="ml-auto rounded-sm p-1 text-[var(--color-text-tertiary)] hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      aria-label={copy.copyAnswer}
      onClick={() => {
        void navigator.clipboard.writeText(text).then(
          () => toast.success(copy.copied),
          (error: unknown) => {
            // The browser refused the clipboard: say so. Anything else stays
            // an unhandled rejection, which the error reporting picks up.
            if (!(error instanceof DOMException)) throw error;
            toast.error(copy.copyFailed);
          },
        );
      }}
    >
      <Copy className="size-3.5" aria-hidden="true" strokeWidth={1.8} />
    </button>
  );
}

// How long the thanks stays after a rating, before the answer shows nothing.
const THANKS_VISIBLE_MS = 10_000;

// One click records the rating: the picked thumb pops while it
// saves, then "Thanks for the feedback" shows for ten seconds and goes. A rated
// answer shows no thumbs again.
function Thumbs({
  conversationId,
  answerId,
  rating,
}: {
  conversationId: string;
  answerId: string;
  rating: AnswerRating | undefined;
}) {
  const rate = useRateMutation(conversationId);
  const [picked, setPicked] = useState<AnswerRating | null>(null);
  const [thanking, setThanking] = useState(false);
  useEffect(() => {
    if (!thanking) return;
    const timer = setTimeout(() => setThanking(false), THANKS_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [thanking]);

  if (thanking)
    return (
      <p
        role="status"
        className="text-xs text-[var(--color-text-tertiary)] motion-safe:animate-in motion-safe:fade-in motion-safe:duration-300"
      >
        {copy.thanks}
      </p>
    );
  if (rating !== undefined) return null;

  const thumbs = [
    { value: 'up', label: copy.rateUp, icon: ThumbsUp },
    { value: 'down', label: copy.rateDown, icon: ThumbsDown },
  ] as const;
  return (
    <div className="flex items-center gap-1">
      {thumbs.map(({ value, label, icon: Icon }) => (
        <Button
          key={value}
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          aria-pressed={picked === value}
          disabled={rate.isPending}
          onClick={() => {
            setPicked(value);
            rate.mutate(
              { answerId, value },
              { onSuccess: () => setThanking(true) },
            );
          }}
          className="size-7 text-[var(--color-text-tertiary)] transition-transform duration-150 active:scale-90 aria-pressed:text-[var(--color-text-accent)] motion-reduce:transition-none motion-reduce:active:scale-100"
        >
          <Icon
            aria-hidden="true"
            className={
              picked === value
                ? 'size-3.5 motion-safe:animate-in motion-safe:zoom-in-50 motion-safe:duration-200'
                : 'size-3.5'
            }
          />
        </Button>
      ))}
      {rate.isError ? (
        <p role="alert" className="text-xs text-[var(--color-text-danger)]">
          {writeErrorMessage(rate.error)}
        </p>
      ) : null}
    </div>
  );
}
