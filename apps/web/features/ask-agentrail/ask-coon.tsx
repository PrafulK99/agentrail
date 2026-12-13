'use client';

import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import Image from 'next/image';
import { usePathname } from 'next/navigation';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@agentrail/ui/components/tooltip';
import { cn } from '@agentrail/ui/lib/utils';
import { activeSettingsDestination } from '../../components/layout/settings-navigation';
import { activeSidebarDestination } from '../../components/layout/sidebar-navigation';
import { routes } from '../../lib/routes';
import {
  commandModifier,
  isChatShortcut,
} from '../command-search/destinations';
import { useChat } from './chat-state';
import { askAgentrailCopy as copy } from './copy';
import { CoonComposer } from './coon-composer';
import { CoonNudge } from './coon-nudge';
import { CoonHeader, CoonHistory } from './coon-panel';
import { CoonThread } from './coon-thread';
import { clampPanelWidth, panelWidth } from './model';

const UNSEEN_ID = 'ask-coon-unseen';

// The shell's last column: the raccoon at the bottom right opens it, and
// ⌘J (Ctrl J elsewhere) opens and closes it from any page except Home, where
// the page's composer is the chat. Escape or Close puts it away; closing
// never stops an answer.
export function AskCoon() {
  const chat = useChat();
  const pathname = usePathname();
  const onHome = pathname === routes.productHome;
  const page =
    activeSettingsDestination(pathname) ?? activeSidebarDestination(pathname);
  const [width, setWidth] = useState<number>(panelWidth.initial);
  // Kept here, not in the composer, so closing the panel keeps the draft.
  const [draft, setDraft] = useState('');
  const panelRef = useRef<HTMLElement>(null);
  const resizing = useRef(false);
  const panelRight = useRef(0);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  const toggle = useEffectEvent(() =>
    chat.open ? chat.closeWindow() : chat.openWindow(),
  );

  useEffect(() => {
    function fit() {
      setWidth((current) => clampPanelWidth(current, window.innerWidth));
    }
    fit();
    window.addEventListener('resize', fit);
    return () => {
      window.removeEventListener('resize', fit);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (onHome || window.innerWidth < 1024) return;
      if (!isChatShortcut(event, commandModifier(navigator.platform))) return;
      event.preventDefault();
      toggle();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onHome]);

  // The button is gone while the panel is open. When the panel closes with
  // focus inside it, focus has fallen to the page, so it goes back to the
  // button; closed with ⌘J from a field on the page, it stays in that field.
  useEffect(() => {
    if (chat.open) {
      wasOpen.current = true;
      return;
    }
    if (wasOpen.current && document.activeElement === document.body)
      buttonRef.current?.focus();
    wasOpen.current = false;
  }, [chat.open]);

  function beginResize(event: ReactPointerEvent<HTMLButtonElement>) {
    if (event.button !== 0) return;
    const panel = panelRef.current;
    if (!panel) return;
    resizing.current = true;
    panelRight.current = panel.getBoundingClientRect().right;
    event.currentTarget.setPointerCapture(event.pointerId);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  }

  function moveResize(event: ReactPointerEvent<HTMLButtonElement>) {
    if (!resizing.current) return;
    setWidth(
      clampPanelWidth(panelRight.current - event.clientX, window.innerWidth),
    );
  }

  function endResize(event: ReactPointerEvent<HTMLButtonElement>) {
    if (!resizing.current) return;
    resizing.current = false;
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function nudgeResize(event: ReactKeyboardEvent<HTMLButtonElement>) {
    const step = event.shiftKey ? 48 : 16;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      setWidth((current) => clampPanelWidth(current + step, window.innerWidth));
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      setWidth((current) => clampPanelWidth(current - step, window.innerWidth));
    }
  }

  if (onHome) return null;

  return (
    <>
      {chat.open ? null : (
        <CoonNudge focusLauncher={() => buttonRef.current?.focus()} />
      )}
      {chat.open ? null : (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              ref={buttonRef}
              type="button"
              aria-label={copy.open}
              aria-expanded={false}
              aria-describedby={chat.unseen ? UNSEEN_ID : undefined}
              className="fixed right-3.5 bottom-6 z-40 bg-transparent p-1 leading-none outline-none drop-shadow-[var(--shadow-popover)] focus-visible:ring-2 focus-visible:ring-ring"
              onClick={chat.openWindow}
            >
              <Image
                src="/brand/agentrail-chat-bubble.png"
                alt=""
                width={100}
                height={70}
                draggable={false}
                sizes="92px"
                className="pointer-events-none block h-14 w-auto max-w-none select-none"
              />
              {/* A saved answer or a card came while the panel was closed. */}
              {chat.unseen ? (
                <>
                  <span
                    aria-hidden="true"
                    className="absolute top-1 right-1 size-2.5 rounded-full bg-[var(--color-bg-accent)] ring-2 ring-background"
                  />
                  <span id={UNSEEN_ID} className="sr-only">
                    {copy.newAnswers}
                  </span>
                </>
              ) : null}
            </button>
          </TooltipTrigger>
          <TooltipContent
            side="left"
            className="hidden min-[1024px]:inline-flex"
          >
            {copy.open}
          </TooltipContent>
        </Tooltip>
      )}
      <aside
        ref={panelRef}
        aria-label={copy.name}
        aria-hidden={chat.open ? undefined : true}
        inert={chat.open ? undefined : true}
        style={{ width: chat.open ? width : 0 }}
        // Escape inside the panel closes it; Escape on the page is the
        // page's own.
        onKeyDown={(event) => {
          if (!chat.open || event.key !== 'Escape' || event.defaultPrevented)
            return;
          event.preventDefault();
          chat.closeWindow();
        }}
        className={cn(
          'relative flex h-dvh min-h-0 shrink-0 justify-end self-stretch overflow-hidden border-l bg-background outline-none transition-[width,border-color,border-width] motion-reduce:transition-none!',
          chat.open
            ? 'border-[var(--color-border-subtle)] duration-[var(--motion-panel-in)] ease-out'
            : 'border-transparent border-l-0 duration-[var(--motion-panel-out)] ease-in',
        )}
      >
        <div
          className={cn(
            'flex h-full min-h-0 shrink-0 flex-col transition-opacity motion-reduce:transition-none!',
            chat.open
              ? 'opacity-100 duration-[var(--motion-panel-in)] ease-out'
              : 'pointer-events-none opacity-0 duration-[var(--motion-panel-out)] ease-in',
          )}
          style={{ width }}
        >
          <button
            type="button"
            role="separator"
            aria-orientation="vertical"
            aria-label={copy.resize}
            aria-valuemin={panelWidth.min}
            aria-valuemax={panelWidth.max}
            aria-valuenow={width}
            className="absolute inset-y-0 left-0 z-10 w-3 cursor-col-resize touch-none outline-none after:absolute after:inset-y-0 after:left-0 after:w-px after:bg-transparent hover:after:w-0.5 hover:after:bg-foreground/30 focus-visible:after:w-0.5 focus-visible:after:bg-foreground/40"
            onPointerDown={beginResize}
            onPointerMove={moveResize}
            onPointerUp={endResize}
            onPointerCancel={endResize}
            onKeyDown={nudgeResize}
          />
          <CoonHeader />
          <div className="min-h-0 flex-1 overflow-y-auto">
            {chat.view === 'conversations' ? <CoonHistory /> : <CoonThread />}
          </div>
          <CoonComposer page={page} value={draft} onValueChange={setDraft} />
        </div>
      </aside>
    </>
  );
}
