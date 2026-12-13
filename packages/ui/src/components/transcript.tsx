'use client';

import { useState, type ComponentProps, type ReactNode } from 'react';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from './collapsible';
import { cn } from '../lib/utils';

// A coding agent's session read back the way its terminal showed it: a
// terminal window, in the terminal profile of the current theme, with a title
// bar over the scrollback. Everything inside takes the profile's colours.
export function TranscriptWindow({
  className,
  ...props
}: ComponentProps<'div'>) {
  return (
    <div
      data-slot="transcript-window"
      className={cn(
        'flex min-w-0 flex-col border bg-background font-mono text-[13px] text-foreground',
        className,
      )}
      {...props}
    />
  );
}

// The window's title between its controls, as a desktop terminal draws it.
export function TranscriptTitleBar({ children }: { children: ReactNode }) {
  return (
    <div className="grid h-9 shrink-0 grid-cols-[1fr_minmax(0,auto)_1fr] items-center gap-3 border-b bg-terminal-bar px-3 text-xs text-muted-foreground">
      <span aria-hidden="true" className="flex gap-1.5 text-sm leading-none">
        <span className="text-terminal-close">●</span>
        <span className="text-terminal-minimize">●</span>
        <span className="text-terminal-zoom">●</span>
      </span>
      <span className="truncate text-center">{children}</span>
    </div>
  );
}

// The scrollback: monospaced, one entry under the other, each call marked with
// a dot and what came back tucked under it. It scrolls inside the window, so
// a long session never stretches the page; name it with `aria-label`.
export function Transcript({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      role="region"
      tabIndex={0}
      className={cn(
        'flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4 leading-relaxed focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
        '[&_:not(pre)>code]:text-terminal-cyan',
        className,
      )}
      {...props}
    />
  );
}

// Who ran, and on what, as the session's first lines.
export function TranscriptBanner({
  icon,
  title,
  children,
}: {
  icon?: ReactNode;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex items-center gap-4 border-b pb-3">
      {icon}
      <div className="flex min-w-0 flex-col">
        <span className="font-bold">{title}</span>
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-muted-foreground">
          {children}
        </span>
      </div>
    </div>
  );
}

// What was typed at the prompt, set off the way a terminal shows it.
export function TranscriptPrompt({ children }: { children: ReactNode }) {
  return (
    <p className="flex min-w-0 gap-2 bg-muted px-2 py-1.5">
      <span aria-hidden="true" className="font-bold text-terminal-green">
        ❯
      </span>
      <span className="min-w-0 break-words whitespace-pre-wrap">
        {children}
      </span>
    </p>
  );
}

// The prompt the session ended at, waiting at its cursor.
export function TranscriptCursor() {
  return (
    <p aria-hidden="true" className="flex gap-2 px-2">
      <span className="font-bold text-terminal-green">❯</span>
      <span className="my-[0.2em] w-[1ch] bg-foreground motion-safe:animate-[terminal-blink_1s_step-end_infinite]" />
    </p>
  );
}

// What the session printed besides its replies and calls: reasoning, an
// error, a bookkeeping event.
export function TranscriptNote({
  tone = 'muted',
  children,
}: {
  tone?: 'muted' | 'danger';
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        'min-w-0 break-words whitespace-pre-wrap',
        tone === 'danger' ? 'text-terminal-red' : 'text-muted-foreground',
      )}
    >
      {children}
    </div>
  );
}

// Text printed exactly as it was stored, in the scrollback itself rather than
// a box of its own, so the window is the only thing that scrolls.
export function TranscriptText({ className, ...props }: ComponentProps<'pre'>) {
  return (
    <pre
      className={cn(
        'min-w-0 font-mono break-words whitespace-pre-wrap text-muted-foreground',
        className,
      )}
      {...props}
    />
  );
}

const CALL_TONES = {
  pending: 'text-muted-foreground',
  succeeded: 'text-terminal-green',
  failed: 'text-terminal-red',
} as const;

// How many lines of a call's input show before the rest folds away, as the
// agent's terminal does for a long command. A fold always hides at least two
// lines; hiding one would save nothing over the hint that replaces it.
const CALL_PREVIEW_LINES = 3;

// A tool call, `tool(input)`, with its output as children. The dot shows its
// state by colour, and `stateLabel` says it to a screen reader. An input over
// a few lines folds to its first ones, and with `fullInput` the call line
// opens to everything the tool was given.
export function TranscriptCall({
  tool,
  input,
  state,
  stateLabel,
  fullInput,
  hints,
  children,
}: {
  tool: string;
  input: string;
  state: keyof typeof CALL_TONES;
  stateLabel: string;
  fullInput?: ReactNode;
  hints?: {
    expand: string;
    collapse: string;
    moreLines: (count: number) => string;
  };
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const dot = (
    <>
      <span aria-hidden="true" className={CALL_TONES[state]}>
        ●
      </span>
      <span className="sr-only">{stateLabel}</span>
    </>
  );
  const call = (shown: string, closed: boolean) => (
    <span className="text-terminal-blue">
      <span className="font-bold">{tool}</span>({shown}
      {closed ? ')' : null}
    </span>
  );
  const lines = input.split('\n');
  const folded =
    lines.length > CALL_PREVIEW_LINES + 1
      ? lines.length - CALL_PREVIEW_LINES
      : 0;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {hints === undefined || (fullInput === undefined && folded === 0) ? (
        <p className="flex min-w-0 gap-2">
          {dot}
          <span className="min-w-0 break-all whitespace-pre-wrap">
            {call(input, true)}
          </span>
        </p>
      ) : (
        <Collapsible
          open={open}
          onOpenChange={setOpen}
          className="flex min-w-0 flex-col gap-1"
        >
          <CollapsibleTrigger className="flex min-w-0 cursor-pointer gap-2 text-left focus-visible:outline-2 focus-visible:outline-ring">
            {dot}
            <span className="min-w-0 break-all whitespace-pre-wrap">
              {open || folded === 0 ? (
                call(input, true)
              ) : (
                <>
                  {call(lines.slice(0, CALL_PREVIEW_LINES).join('\n'), false)}
                  <span className="text-muted-foreground">
                    {'\n'}
                    {hints.moreLines(folded)}
                  </span>
                </>
              )}{' '}
              <span className="text-muted-foreground hover:text-foreground">
                {open ? hints.collapse : hints.expand}
              </span>
            </span>
          </CollapsibleTrigger>
          {fullInput === undefined ? null : (
            <CollapsibleContent className="min-w-0 pl-5">
              {fullInput}
            </CollapsibleContent>
          )}
        </Collapsible>
      )}
      {children}
    </div>
  );
}

// What a call gave back. `preview` is its first line; with `children`, the
// whole output opens in place of it. A failed one is shown in the danger
// colour, and `failedLabel` says so to a screen reader.
export function TranscriptOutput({
  preview,
  failed = false,
  failedLabel,
  hints,
  children,
}: {
  preview: string;
  failed?: boolean;
  failedLabel?: string;
  hints?: { expand: string; collapse: string };
  children?: ReactNode;
}) {
  const tone = failed ? 'text-terminal-red' : undefined;
  const failure = failed ? (
    <span className="sr-only">{failedLabel} </span>
  ) : null;
  if (children === undefined || hints === undefined)
    return (
      <p className="flex min-w-0 gap-2 pl-5 text-muted-foreground">
        <span aria-hidden="true">⎿</span>
        <span className={cn('min-w-0 break-words whitespace-pre-wrap', tone)}>
          {failure}
          {preview}
        </span>
      </p>
    );
  // The hint runs on from the preview's last word, as one line of text.
  return (
    <Collapsible className="group/output flex min-w-0 flex-col gap-1 pl-5">
      <CollapsibleTrigger className="flex min-w-0 cursor-pointer gap-2 text-left text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
        <span aria-hidden="true">⎿</span>
        <span className="min-w-0 break-words whitespace-pre-wrap">
          <span className="group-data-[state=open]/output:hidden">
            {failure}
            <span className={tone}>{preview}</span> {hints.expand}
          </span>
          <span className="hidden group-data-[state=open]/output:inline">
            {hints.collapse}
          </span>
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent className="min-w-0 pl-5">
        {children}
      </CollapsibleContent>
    </Collapsible>
  );
}
