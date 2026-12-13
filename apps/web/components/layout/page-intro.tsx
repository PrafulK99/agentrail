'use client';

import { Info } from 'lucide-react';
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from '@agentrail/ui/components/tooltip';
import { contextCopy } from '../../features/context/copy';

/**
 * The information mark after the top bar's page title. Pointing at it or
 * focusing it opens the page's intro card, "About {page}" and one sentence;
 * leaving closes it. It never opens by itself, has nothing to dismiss and
 * stores nothing.
 */
export function PageIntro({ page, intro }: { page: string; intro: string }) {
  const title = contextCopy.pageIntro(page);
  return (
    <Tooltip disableHoverableContent={false}>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={title}
          className="inline-flex size-5 shrink-0 cursor-help items-center justify-center rounded-sm text-[var(--color-text-tertiary)] outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        >
          <Info aria-hidden="true" className="size-3.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent
        side="bottom"
        align="start"
        aria-label={intro}
        className="flex w-[300px] max-w-[min(300px,var(--radix-tooltip-content-available-width))] flex-col items-start gap-1 p-3.5 shadow-[var(--shadow-popover)]"
      >
        <span className="text-[13px] font-semibold">{title}</span>
        <span className="text-[13px] leading-[19px] text-[color-mix(in_srgb,var(--color-text-tooltip)_80%,transparent)]">
          {intro}
        </span>
      </TooltipContent>
    </Tooltip>
  );
}
