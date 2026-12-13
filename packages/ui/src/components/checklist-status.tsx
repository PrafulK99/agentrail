import { Check, Circle, CircleAlert, Clock, Minus } from 'lucide-react';
import { cn } from '../lib/utils';

// A checklist step's state: done, started and waiting for its first evidence,
// set up but falling short, not started, or not needed here.
const statusStyles = {
  Done: {
    container: 'bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]',
    icon: Check,
  },
  Waiting: {
    container: 'bg-[var(--tone-info-bg)] text-[var(--tone-info-ink)]',
    icon: Clock,
  },
  'Needs attention': {
    container: 'bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]',
    icon: CircleAlert,
  },
  'To do': {
    container: 'bg-[var(--badge-neutral-bg)] text-[var(--badge-neutral-ink)]',
    icon: Circle,
  },
  'Not needed': {
    container:
      'bg-[var(--color-bg-subtle)] text-[var(--color-text-muted-strong)]',
    icon: Minus,
  },
} as const;

type ChecklistStatusValue = keyof typeof statusStyles;

function ChecklistStatus({
  status,
  className,
}: {
  status: ChecklistStatusValue;
  className?: string | undefined;
}) {
  const { container, icon: Icon } = statusStyles[status];

  return (
    <span
      data-slot="checklist-status"
      className={cn(
        'inline-flex h-6 w-fit shrink-0 items-center gap-1.5 rounded px-2.5 text-xs leading-none font-semibold whitespace-nowrap',
        container,
        className,
      )}
    >
      <Icon aria-hidden="true" className="size-3 shrink-0" />
      {status}
    </span>
  );
}

// The status alone, for a row too narrow for the label. Done and a step that
// needs attention differ in shape. To do and Waiting share an empty ring; the
// tag carries Waiting's clock. Decorative: the row says the status in words.
const statusMarks = {
  Done: { icon: Check, ink: 'text-[var(--tone-success-ink)]' },
  Waiting: { icon: Circle, ink: 'text-[var(--color-text-muted-strong)]' },
  'Needs attention': {
    icon: CircleAlert,
    ink: 'text-[var(--tone-warning-ink)]',
  },
  'To do': { icon: Circle, ink: 'text-[var(--color-text-muted-strong)]' },
  'Not needed': { icon: Minus, ink: 'text-[var(--color-text-muted-strong)]' },
} as const;

function ChecklistStatusMark({
  status,
  className,
}: {
  status: ChecklistStatusValue;
  className?: string | undefined;
}) {
  const { icon: Icon, ink } = statusMarks[status];
  return (
    <Icon
      aria-hidden="true"
      data-slot="checklist-status-mark"
      className={cn('size-3.5 shrink-0', ink, className)}
    />
  );
}

export { ChecklistStatus, ChecklistStatusMark, type ChecklistStatusValue };
