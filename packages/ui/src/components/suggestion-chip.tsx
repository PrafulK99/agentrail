import { Plus } from 'lucide-react';

import { cn } from '../lib/utils';

function SuggestionChip({
  children,
  font = 'mono',
  className,
}: {
  children: string;
  font?: 'mono' | 'text';
  className?: string | undefined;
}) {
  return (
    <span
      data-slot="suggestion-chip"
      className={cn(
        'inline-flex h-7 w-fit items-center gap-1 rounded border border-dashed border-[var(--color-border-button)] px-2.5 text-xs leading-4 text-foreground',
        font === 'mono' &&
          'font-[family-name:var(--font-chakra-petch)] font-medium',
        className,
      )}
    >
      <Plus className="size-3 shrink-0" aria-hidden="true" />
      {children}
    </span>
  );
}

export { SuggestionChip };
