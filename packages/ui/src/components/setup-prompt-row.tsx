'use client';

import type { ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';

import { cn } from '../lib/utils';
import { Checkbox } from './checkbox';

function SetupPromptRow({
  prompt,
  type,
  logo,
  checked,
  onCheckedChange,
  className,
}: {
  prompt: string;
  type: string;
  logo?: ReactNode;
  checked: boolean;
  onCheckedChange?: (checked: boolean) => void;
  className?: string | undefined;
}) {
  return (
    <div
      data-slot="setup-prompt-row"
      className={cn(
        'flex h-11 w-full max-w-[420px] items-center gap-2.5 rounded-lg border border-border bg-background py-2.5 pr-2 pl-3',
        className,
      )}
    >
      <Checkbox
        checked={checked}
        aria-label={prompt}
        className="size-4"
        onCheckedChange={(value) => onCheckedChange?.(value === true)}
      />
      <span className="min-w-0 flex-1 truncate text-sm leading-5 text-foreground">
        {prompt}
      </span>
      <span className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-border bg-card px-2 py-0.5 text-xs leading-4 text-foreground">
        {logo}
        {type}
      </span>
      <ChevronDown className="size-4 shrink-0 text-foreground" />
    </div>
  );
}

export { SetupPromptRow };
