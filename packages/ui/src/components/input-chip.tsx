import { X } from 'lucide-react';

import { cn } from '../lib/utils';

function InputChip({
  children,
  tone = 'light',
  onRemove,
  className,
}: {
  children: string;
  tone?: 'light' | 'dark';
  onRemove: () => void;
  className?: string | undefined;
}) {
  return (
    <span
      data-slot="input-chip"
      className={cn(
        'inline-flex h-7 w-fit items-center gap-1 rounded py-0.5 pr-1 pl-2 text-xs leading-4',
        tone === 'dark'
          ? 'bg-primary text-primary-foreground'
          : 'bg-[var(--badge-neutral-bg)] text-foreground',
        className,
      )}
    >
      {children}
      <button
        type="button"
        aria-label={`Remove ${children}`}
        className="inline-flex size-5 items-center justify-center rounded text-current outline-none hover:bg-current/10 focus-visible:ring-2 focus-visible:ring-ring"
        onClick={onRemove}
      >
        <X className="size-3" aria-hidden="true" />
      </button>
    </span>
  );
}

export { InputChip };
