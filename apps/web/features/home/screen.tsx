'use client';

import { useEffect, useRef, useState } from 'react';
import { useSession } from '@agentrail/web-auth';
import { Button } from '@agentrail/ui/components/button';
import { writeErrorMessage } from '../../lib/api-error-message';
import { useOrganization } from '../../lib/organization-context';
import { CoonThread } from '../ask-agentrail/coon-thread';
import { useChat } from '../ask-agentrail/chat-state';
import { ReadyNotice } from '../setup/ready-notice';
import { homeCopy } from './copy';
import { HomeComposer } from './home-composer';
import { AskCards, QuickActions } from './home-sections';
import { quickActions, type AskSuggestion } from './model';

function isEditable(target: EventTarget | null) {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
  );
}

export function HomeScreen() {
  const { organization } = useOrganization();
  const { user } = useSession();
  const chat = useChat();
  const inputRef = useRef<HTMLInputElement>(null);
  const [prompt, setPrompt] = useState('');
  const [flashKey, setFlashKey] = useState(0);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey)
        return;
      if (isEditable(event.target) || document.querySelector('[role="dialog"]'))
        return;
      event.preventDefault();
      setPrompt('/');
      inputRef.current?.focus();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // A question from Home starts a conversation and shows it on the page
  //. A follow-up stays in that conversation. A refusal shows under
  // the field, which keeps the question. Once asked, the field empties,
  // unless the person has started another question while this one was sent.
  function send(value: string, fresh: boolean) {
    chat.ask(value, {
      newConversation: fresh,
      dock: false,
      onAsked: () =>
        setPrompt((current) => (current.trim() === value ? '' : current)),
    });
  }

  function continueConversation(conversationId: string) {
    chat.showOnHome(conversationId);
    setPrompt('');
  }

  function applySuggestion(suggestion: AskSuggestion) {
    setPrompt(suggestion.text);
    setFlashKey((current) => current + 1);
    inputRef.current?.focus();
  }

  // The conversation stays with the chat, above this page, so leaving and
  // coming back still shows it. New chat is the only thing that clears it.
  const threadVisible =
    chat.homeThread && (chat.conversationId !== null || chat.asking.isPending);
  const composer = (
    <HomeComposer
      value={prompt}
      onValueChange={setPrompt}
      onSubmit={(value) => send(value, !threadVisible)}
      sending={chat.asking.isPending}
      unavailableReason={chat.unavailableReason}
      refusal={
        chat.asking.isError ? writeErrorMessage(chat.asking.error) : null
      }
      stop={
        chat.writing && chat.conversationId
          ? { conversationId: chat.conversationId }
          : null
      }
      canAsk={chat.canAsk}
      flashKey={flashKey}
      inputRef={inputRef}
    />
  );

  // One tree, with the composer in the same place either way, so the first
  // question does not unmount the field the person is typing in.
  return (
    <div className="mx-auto flex w-full max-w-[760px] flex-1 flex-col">
      <div
        className={threadVisible ? 'flex justify-end' : 'flex flex-col pt-10'}
      >
        {threadVisible ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              chat.newChat();
              setPrompt('');
            }}
          >
            {homeCopy.thread.newChat}
          </Button>
        ) : (
          <>
            <ReadyNotice />
            <header className="flex flex-col gap-1.5">
              <h1 className="text-[30px] leading-[38px] font-semibold tracking-[-0.7px]">
                {homeCopy.greeting(user?.firstName ?? null)}
              </h1>
              <p className="text-[14px] leading-[22px] text-muted-foreground">
                {homeCopy.subtitle(organization.name)}
              </p>
            </header>
          </>
        )}
      </div>
      <div
        className={threadVisible ? 'min-h-0 flex-1 overflow-y-auto' : undefined}
      >
        {threadVisible ? <CoonThread /> : null}
      </div>
      {/* Room above the ask box for the raccoon's ears at rest (28px over its
          top edge), so they never sit on the subtitle or the thread. */}
      <div data-tour="composer" className={threadVisible ? 'pt-8' : 'mt-8'}>
        {composer}
      </div>
      {threadVisible ? null : (
        <div className="mt-4 flex flex-col gap-6">
          <div data-tour="homeShort">
            <QuickActions actions={quickActions} />
          </div>
          <AskCards
            onUseSuggestion={applySuggestion}
            onContinue={continueConversation}
          />
        </div>
      )}
    </div>
  );
}
