import type { ReactNode } from 'react';
import { X } from 'lucide-react';

import { cn } from '../lib/utils';

function ActiveFilterChip({
  filterKey,
  value,
  onRemove,
  className,
}: {
  filterKey: string;
  value: ReactNode;
  onRemove: () => void;
  className?: string | undefined;
}) {
  return (
    <span
      data-slot="active-filter-chip"
      className={cn(
        'inline-flex h-7 w-fit items-center gap-1 rounded bg-[var(--badge-neutral-bg)] pr-1 pl-2.5 text-xs leading-4',
        className,
      )}
    >
      <span className="text-muted-foreground">{filterKey}</span>
      <span className="font-medium text-foreground">{value}</span>
      <button
        type="button"
        aria-label={`Remove ${filterKey} filter`}
        className="inline-flex size-5 items-center justify-center rounded text-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
        onClick={onRemove}
      >
        <X className="size-3" aria-hidden="true" />
      </button>
    </span>
  );
}

export { ActiveFilterChip };
