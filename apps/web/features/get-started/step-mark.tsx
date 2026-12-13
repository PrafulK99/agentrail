'use client';

import { useState } from 'react';
import { ChecklistStatusMark } from '@agentrail/ui/components/checklist-status';
import type { ChecklistStatusValue } from '@agentrail/ui/components/checklist-status';
import { cn } from '@agentrail/ui/lib/utils';

/**
 * A step's state as a small circle. Done is a check and a step that needs
 * attention is an alert. To do and Waiting are the same empty ring; the
 * tag beside the name carries Waiting's clock.
 */
export function StepMark({
  status,
  current = false,
  className,
}: {
  status: ChecklistStatusValue;
  current?: boolean;
  className?: string;
}) {
  const pop = useMarkPop(status);
  return (
    <span
      key={pop}
      aria-hidden="true"
      data-slot="get-started-mark"
      className={cn(
        'mt-px grid size-4 shrink-0 place-items-center rounded-full motion-safe:transition-[background-color,box-shadow] motion-safe:duration-200',
        className,
        pop > 0 &&
          'motion-safe:animate-in motion-safe:zoom-in-75 motion-safe:fade-in motion-safe:duration-200',
        status === 'Done' &&
          'bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]',
        status === 'Needs attention' &&
          'bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]',
        (status === 'To do' || status === 'Waiting') &&
          'shadow-[inset_0_0_0_1.5px_var(--color-border-strong)]',
        (status === 'To do' || status === 'Waiting') &&
          current &&
          'shadow-[inset_0_0_0_1.5px_var(--color-text-primary)]',
      )}
    >
      {status === 'To do' || status === 'Waiting' ? null : (
        <ChecklistStatusMark status={status} className="size-2.5" />
      )}
    </span>
  );
}

/** A token that changes when the state changes, so the new mark pops in. */
function useMarkPop(status: ChecklistStatusValue) {
  const [pop, setPop] = useState(0);
  const [shown, setShown] = useState(status);
  if (shown !== status) {
    setShown(status);
    setPop((count) => count + 1);
  }
  return pop;
}
