import type { ReactNode } from 'react';

import { cn } from '../lib/utils';

// A colored label with a square dot. `tone` selects the tag palette
// (`data-tag-tone` in globals.css): research, implement, installation,
// integration, troubleshooting, added-0, added-1, added-2.
function TagChip({
  tone,
  className,
  children,
}: {
  tone: string;
  className?: string | undefined;
  children: ReactNode;
}) {
  return (
    <span
      data-slot="tag-chip"
      data-tag-tone={tone}
      className={cn(
        'inline-flex max-w-full min-w-0 items-center gap-2 rounded-md bg-[var(--tag-bg)] px-2.5 py-1.5 text-[13px] leading-[18px] font-medium text-[var(--tag-ink)]',
        className,
      )}
    >
      <span
        aria-hidden="true"
        className="size-2 shrink-0 rounded-[1px] bg-[var(--tag-dot)]"
      />
      <span className="min-w-0 truncate">{children}</span>
    </span>
  );
}

export { TagChip };
