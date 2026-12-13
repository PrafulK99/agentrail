'use client';

import { useRef, useState, type ReactNode } from 'react';
import { Info } from 'lucide-react';

import { cn } from '../lib/utils';
import { Tooltip, TooltipContent, TooltipTrigger } from './tooltip';

/**
 * A small information mark beside a label that explains it on hover, focus,
 * or a click or tap, which a touch screen needs as it has no hover. Each
 * press changes it once: a press on a shut tip opens it, on an open one
 * shuts it. Escape and a press outside close it too. `label` names the explanation for a screen
 * reader ("About Average ATCR"); `children` is the explanation itself.
 */
export function InfoTip({
  label,
  children,
  className,
}: {
  label: string;
  children: ReactNode;
  className?: string | undefined;
}) {
  const [open, setOpen] = useState(false);
  // Whether it was open when the press began: a tap's focus opens it before
  // the click arrives, so the click sets the opposite of this, not of now.
  const openAtPress = useRef<boolean | null>(null);
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          // Radix closes on its trigger's pointerdown and click; preventing
          // both leaves one change per press, here.
          onPointerDown={(event) => {
            event.preventDefault();
            openAtPress.current = open;
          }}
          onClick={(event) => {
            event.preventDefault();
            // A keyboard Enter or Space clicks with no press before it.
            const wasOpen = openAtPress.current ?? open;
            openAtPress.current = null;
            setOpen(!wasOpen);
          }}
          className={cn(
            'inline-flex size-4 shrink-0 cursor-help items-center justify-center rounded-sm align-middle text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring',
            className,
          )}
        >
          <Info className="size-3.5" aria-hidden="true" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-xs text-left">
        <span>{children}</span>
      </TooltipContent>
    </Tooltip>
  );
}
