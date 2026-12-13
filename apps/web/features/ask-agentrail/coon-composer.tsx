'use client';

import {
  useEffect,
  useId,
  useRef,
  type Dispatch,
  type SetStateAction,
} from 'react';
import {
  ArrowUp,
  LoaderCircle,
  Square,
  X,
  type LucideIcon,
} from 'lucide-react';
import { Button } from '@agentrail/ui/components/button';
import { Label } from '@agentrail/ui/components/label';
import { Switch } from '@agentrail/ui/components/switch';
import { cn } from '@agentrail/ui/lib/utils';
import { useStopMutation } from '../../api/ask-agentrail/mutations';
import { writeErrorMessage } from '../../lib/api-error-message';
import { useChat } from './chat-state';
import { askAgentrailCopy } from './copy';

const copy = askAgentrailCopy.composer;

// Enter sends; Shift+Enter is a new line. While an answer is written, Stop
// takes Send's place. A refusal, such as a reached limit, shows
// above the field in the API's words, and the field keeps its text.
// The chip names the page the question is asked from, and the record on
// screen with a control that leaves it out. The draft
// lives above the panel, so closing the panel keeps it.
export function CoonComposer({
  page,
  value,
  onValueChange,
}: {
  page: { label: string; icon: LucideIcon };
  value: string;
  onValueChange: Dispatch<SetStateAction<string>>;
}) {
  const chat = useChat();
  const hintId = useId();
  const noteId = useId();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const sending = chat.asking.isPending;
  // Enter still reaches submit while Stop shows: the API refuses a second
  // question while an answer is written.
  const canSend =
    value.trim().length > 0 && !sending && !chat.writing && chat.canAsk;

  // The panel opens, a conversation changes, and History closes, ready to
  // type into. History holds focus in its own search while it is open.
  const listing = chat.view === 'conversations';
  useEffect(() => {
    if (listing) return;
    inputRef.current?.focus();
  }, [chat.conversationId, listing]);

  // Asked, the field empties, unless the person has started another
  // question while this one was sent.
  function submit() {
    if (!canSend) return;
    const text = value.trim();
    chat.ask(text, {
      onAsked: () =>
        onValueChange((current) => (current.trim() === text ? '' : current)),
    });
  }

  const refusal = chat.asking.isError
    ? writeErrorMessage(chat.asking.error)
    : chat.unavailableReason;

  return (
    <form
      className="shrink-0 px-3 pt-2 pb-3"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {refusal ? (
        <p
          id={noteId}
          role="alert"
          className="mb-2 px-1 text-xs text-[var(--color-text-danger)]"
        >
          {refusal}
        </p>
      ) : null}
      <div
        aria-busy={sending}
        className="rounded-md border border-foreground/10 bg-background px-3 pt-2.5 pb-2 focus-within:border-ring focus-within:ring-1 focus-within:ring-ring shadow-[var(--shadow-popover)]"
      >
        <textarea
          ref={inputRef}
          disabled={!chat.canAsk}
          value={value}
          rows={2}
          placeholder={copy.placeholder}
          aria-label={copy.label}
          aria-describedby={refusal ? `${hintId} ${noteId}` : hintId}
          className="w-full resize-none bg-transparent text-sm leading-[21px] text-foreground outline-none placeholder:text-[var(--color-icon-secondary)]"
          onChange={(event) => onValueChange(event.target.value)}
          onKeyDown={(event) => {
            // Enter that confirms an IME word does not send.
            if (
              event.key !== 'Enter' ||
              event.shiftKey ||
              event.nativeEvent.isComposing
            )
              return;
            event.preventDefault();
            submit();
          }}
        />
        <div className="mt-2 flex items-center gap-1.5">
          <PageChip page={page} />
          {chat.writing && chat.conversationId ? (
            <StopButton conversationId={chat.conversationId} />
          ) : (
            <Button
              type="submit"
              variant="ghost"
              size="icon-sm"
              disabled={!canSend}
              aria-label={sending ? copy.sending : copy.send}
              className={cn(
                'ml-auto size-8',
                canSend || sending
                  ? 'bg-foreground text-background hover:bg-foreground/90 hover:text-background disabled:opacity-100'
                  : 'bg-[var(--badge-neutral-bg)] text-[var(--color-icon-secondary)]',
              )}
            >
              {sending ? (
                <LoaderCircle
                  aria-hidden="true"
                  className="motion-safe:animate-spin"
                />
              ) : (
                <ArrowUp aria-hidden="true" strokeWidth={1.8} />
              )}
            </Button>
          )}
        </div>
      </div>
      <AutoApproveSwitch />
      <p id={hintId} className="sr-only">
        {copy.hint}
      </p>
    </form>
  );
}

// Auto-approve for the open conversation: while it is on, changes
// run at once and show as done; runs and scans still wait on their card.
function AutoApproveSwitch() {
  const chat = useChat();
  const id = useId();
  return (
    <div className="mt-2 flex items-center gap-2 px-1">
      <Switch
        id={id}
        checked={chat.autoApprove}
        onCheckedChange={chat.setAutoApprove}
        className="h-4 w-7 shrink-0 [&>span]:size-3 [&>span]:data-[state=checked]:translate-x-[13px] [&>span]:data-[state=unchecked]:translate-x-[2px]"
      />
      <Label
        htmlFor={id}
        className="shrink-0 text-xs font-medium text-[var(--color-text-label)]"
      >
        {copy.autoApprove}
      </Label>
      <span className="min-w-0 text-xs text-[var(--color-text-tertiary)]">
        {chat.autoApprove ? copy.autoApproveOn : copy.autoApproveOff}
      </span>
    </div>
  );
}

function StopButton({ conversationId }: { conversationId: string }) {
  const stop = useStopMutation(conversationId);
  return (
    <>
      {stop.isError ? (
        <p
          role="alert"
          className="ml-auto truncate text-xs text-[var(--color-text-danger)]"
        >
          {writeErrorMessage(stop.error)}
        </p>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={copy.stop}
        disabled={stop.isPending}
        onClick={() => stop.mutate()}
        className={cn(
          'size-8 bg-foreground text-background hover:bg-foreground/90 hover:text-background',
          !stop.isError && 'ml-auto',
        )}
      >
        <Square aria-hidden="true" className="size-3.5 fill-current" />
      </Button>
    </>
  );
}

// The page the question is asked from, and the record on screen with a
// control that leaves it out of the next question.
function PageChip({ page }: { page: { label: string; icon: LucideIcon } }) {
  const chat = useChat();
  const record = chat.pageRecord;
  const PageIcon = page.icon;
  return (
    <span className="inline-flex h-[26px] min-w-0 items-center gap-1.5 rounded-md border border-foreground/10 px-2 text-xs font-medium text-[var(--color-text-label)]">
      <PageIcon
        className="size-3 shrink-0"
        aria-hidden="true"
        strokeWidth={1.8}
      />
      <span className="sr-only">
        {record ? copy.record(page.label, record.name) : copy.page(page.label)}
      </span>
      <span aria-hidden="true" className="truncate">
        {record ? page.label + ' · ' + record.name : page.label}
      </span>
      {record ? (
        <button
          type="button"
          aria-label={copy.removeRecord(record.name)}
          className="-mr-1 shrink-0 rounded-sm p-0.5 text-[var(--color-icon-secondary)] hover:text-foreground"
          onClick={chat.dropPageRecord}
        >
          <X aria-hidden="true" className="size-3" strokeWidth={1.8} />
        </button>
      ) : null}
    </span>
  );
}
