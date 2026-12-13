'use client';

import { useEffect, type ReactNode } from 'react';
import Link from 'next/link';
import { useSession } from '@agentrail/web-auth';
import { ArrowRight } from 'lucide-react';
import { Badge } from '@agentrail/ui/components/badge';
import { Button } from '@agentrail/ui/components/button';
import { ChecklistStatus } from '@agentrail/ui/components/checklist-status';
import { ProgressRing } from '@agentrail/ui/components/progress-ring';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { cn } from '@agentrail/ui/lib/utils';
import type { GetStartedReason } from '@agentrail/contracts';
import { useGetStartedChecklist } from '../../api/get-started/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { RequestError } from '../../components/feedback/request-error';
import { useOrganization } from '../../lib/organization-context';
import { useLocationSearch } from '../../lib/url-state';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { aboutLabel, tooltips } from '../../copy/tooltips';
import { getStartedCopy as copy } from './copy';
import {
  checklistView,
  correctionHref,
  type ChecklistView,
  type StepRow,
} from './model';
import { STATUS } from './status';
import { StepMark } from './step-mark';
import { StepIcon } from './step-icon';
import { TourPending } from '../tour/tour-pending';

/**
 * Where an Admin puts right a step that does not apply: the Brand Vault and
 * readiness settings are theirs to change.
 */
function correction(reason: GetStartedReason) {
  const href = correctionHref(reason);
  if (href === null) return null;
  return {
    href,
    label:
      reason === 'readiness_off'
        ? copy.openReadinessSettings
        : copy.correctInBrandVault,
  };
}

/** The step's reason, which the API sends for every step that needs one. */
function reasonOf(row: StepRow): GetStartedReason {
  if (row.reason === null)
    throw new Error(`The ${row.id} step came without its reason.`);
  return row.reason;
}

/** The step's state, said in a sentence. */
function stateSentence(row: StepRow): string {
  if (row.applies === 'no') return copy.reasons[reasonOf(row)];
  if (row.applies === 'waiting_on_research') return copy.pendingResearchHint;
  switch (row.state) {
    case 'done':
      return copy.done;
    case 'to_do':
      return copy.toDo;
    case 'waiting':
      return copy.waiting[row.id] ?? copy.waitingForEvent;
    case 'attention':
      return copy.reasons[reasonOf(row)];
  }
}

export function GetStartedScreen() {
  const { role } = useOrganization();
  const checklist = useGetStartedChecklist();
  const step = useLocationSearch().get('step');
  const view =
    checklist.data === undefined
      ? undefined
      : checklistView(checklist.data, role);
  useEffect(() => {
    if (step === null) return;
    const row = document.getElementById(`get-started-${step}`);
    if (row === null) return;
    const reduce = window.matchMedia(
      '(prefers-reduced-motion: reduce)',
    ).matches;
    row.scrollIntoView({
      block: 'nearest',
      behavior: reduce ? 'auto' : 'smooth',
    });
  }, [step]);

  if (hasBlockingQueryError(checklist)) {
    return (
      <PageFrame>
        <RequestError
          error={checklist.error}
          presentation="blocking"
          retry={() => void checklist.refetch()}
        />
      </PageFrame>
    );
  }
  if (view === undefined) return <GetStartedLoading />;

  return (
    <PageFrame>
      {checklist.isError ? (
        <RequestError
          error={checklist.error}
          presentation="refresh"
          retry={() => void checklist.refetch()}
        />
      ) : null}
      <Checklist view={view} namedId={step} admin={role === 'admin'} />
    </PageFrame>
  );
}

/** The page's heading, in every state. */
function PageFrame({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto flex w-full max-w-6xl min-w-0 flex-col gap-8 pb-6">
      <h1 className="sr-only">{copy.navigation}</h1>
      {children}
    </div>
  );
}

/**
 * Steps of one kind sit together. Within a kind they keep the checklist's
 * order. Finished steps come last.
 */
const STEP_KIND = [
  'attention',
  'to_do',
  'waiting',
  'waiting_on_research',
  'not_needed',
  'done',
] as const;

function stepKind(row: StepRow): (typeof STEP_KIND)[number] {
  if (row.applies === 'yes' && row.state === 'done') return 'done';
  if (row.applies === 'no') return 'not_needed';
  if (row.applies === 'waiting_on_research') return 'waiting_on_research';
  if (row.state === 'attention') return 'attention';
  if (row.state === 'waiting') return 'waiting';
  return 'to_do';
}

function orderedSteps(steps: readonly StepRow[]): StepRow[] {
  const groups = STEP_KIND.map(() => [] as StepRow[]);
  for (const row of steps) {
    groups[STEP_KIND.indexOf(stepKind(row))]?.push(row);
  }
  return groups.flat();
}

function Checklist({
  view,
  namedId,
  admin,
}: {
  view: ChecklistView;
  namedId: string | null;
  admin: boolean;
}) {
  return (
    <div className="flex flex-col gap-8">
      <div data-tour="progress">
        <Heading done={view.done} total={view.total} />
      </div>
      <div className="rounded-md bg-[var(--color-bg-subtle)] p-2">
        <nav aria-label={copy.stepList}>
          <ol className="flex flex-col gap-1.5">
            {orderedSteps(view.steps).map((row) => (
              <StepCard
                key={row.id}
                row={row}
                named={row.id === namedId}
                admin={admin}
              />
            ))}
          </ol>
        </nav>
      </div>
    </div>
  );
}

function Heading({ done, total }: { done: number; total: number }) {
  const { organization } = useOrganization();
  const { user } = useSession();
  const ratio = total === 0 ? 0 : done / total;
  return (
    <div className="flex items-center justify-between gap-6">
      <div className="min-w-0">
        <p className="text-lg font-medium tracking-tight break-words text-foreground">
          {copy.welcome(user?.firstName ?? null, organization.name)}
        </p>
        <p
          key={done}
          className="mt-0.5 text-sm text-muted-foreground tabular-nums motion-safe:animate-in motion-safe:fade-in motion-safe:duration-200"
        >
          {copy.progress(done, total)}
        </p>
      </div>
      <ProgressRing value={ratio} size={40} />
    </div>
  );
}

function StepCard({
  row,
  named,
  admin,
}: {
  row: StepRow;
  named: boolean;
  admin: boolean;
}) {
  const step = copy.steps[row.id];
  const line = subtitle(row);
  const done = row.applies === 'yes' && row.state === 'done';
  return (
    <li
      data-tour={row.id === 'research' ? 'first' : undefined}
      id={`get-started-${row.id}`}
      className={cn(
        'rounded-md bg-[var(--color-bg-canvas)] motion-safe:transition-colors motion-safe:duration-200',
        named && 'bg-[var(--color-bg-highlight)]',
      )}
    >
      <div className="flex items-center gap-3 px-3.5 py-3">
        <StepMark status={STATUS[row.state]} className="mt-0" />
        <StepIcon id={row.id} className="size-4" />
        <span className="grid min-w-0 flex-1 gap-1">
          <span className="flex min-w-0 items-center gap-2">
            <span
              className={cn(
                'truncate text-sm font-medium text-foreground',
                done && 'text-muted-foreground line-through',
              )}
            >
              {step.title}
            </span>
            {tooltips.getStartedStep[row.id] === undefined ? null : (
              <InfoTip label={aboutLabel(copy.terms[row.id] ?? step.title)}>
                {tooltips.getStartedStep[row.id]}
              </InfoTip>
            )}
            <span
              key={`${row.applies}-${row.state}`}
              className="shrink-0 motion-safe:animate-in motion-safe:fade-in motion-safe:zoom-in-95 motion-safe:duration-200"
            >
              <RowStatus row={row} />
            </span>
          </span>
          <span
            key={line}
            className="line-clamp-2 text-xs leading-4 text-muted-foreground motion-safe:animate-in motion-safe:fade-in motion-safe:duration-200"
          >
            {line}
          </span>
        </span>
        <StepAction row={row} admin={admin} />
      </div>
    </li>
  );
}

/** The line under the name: where the step stands, or what it gives. */
function subtitle(row: StepRow): string {
  if (
    row.applies !== 'yes' ||
    row.state === 'waiting' ||
    row.state === 'attention'
  ) {
    return stateSentence(row);
  }
  return copy.steps[row.id].gives;
}

/** The state, on the right of a row. A step that does not apply says so. */
function RowStatus({ row }: { row: StepRow }) {
  if (row.applies === 'waiting_on_research') {
    return (
      <Badge variant="neutral" className="h-6 px-2">
        {copy.pendingResearch}
      </Badge>
    );
  }
  if (row.applies === 'no') return <ChecklistStatus status="Not needed" />;
  return <ChecklistStatus status={STATUS[row.state]} />;
}

/** The next thing to do, beside the state. Nothing, once the step is done. */
function StepAction({ row, admin }: { row: StepRow; admin: boolean }) {
  const step = copy.steps[row.id];
  const fix =
    row.applies === 'no' && row.reason !== null ? correction(row.reason) : null;
  let action: ReactNode = null;
  if (row.applies !== 'yes') {
    action =
      fix && admin ? (
        <Button asChild variant="link" size="sm" className="h-auto px-0">
          <Link href={fix.href}>{fix.label}</Link>
        </Button>
      ) : null;
  } else if (row.state !== 'done' && row.action === 'open') {
    action = (
      <Button asChild variant="link" size="sm" className="h-auto px-0">
        <Link href={row.href}>
          {step.open}
          <ArrowRight aria-hidden="true" />
        </Link>
      </Button>
    );
  } else if (row.state !== 'done') {
    action = (
      <p className="text-sm font-medium whitespace-nowrap">
        {copy.adminSetsUp}
      </p>
    );
  }
  if (action === null) return null;
  return (
    <span
      key={`${row.applies}-${row.state}-${row.action}`}
      className="shrink-0 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-right-1 motion-safe:duration-200"
    >
      {action}
    </span>
  );
}

/** The page while its first read is under way; also the route's fallback. */
export function GetStartedLoading() {
  return (
    <PageFrame>
      <TourPending>
        <StepsSkeleton />
      </TourPending>
    </PageFrame>
  );
}

function StepsSkeleton() {
  return (
    <div role="status" className="flex flex-col gap-8">
      <span className="sr-only">{copy.loading}</span>
      <div
        aria-hidden="true"
        className="flex flex-col gap-8 [&_[data-slot=skeleton]]:motion-reduce:animate-none"
      >
        <div className="flex items-center justify-between">
          <div className="flex flex-col gap-2">
            <Skeleton className="h-6 w-64" />
            <Skeleton className="h-4 w-24" />
          </div>
          <Skeleton className="size-10 rounded-full" />
        </div>
        <div className="flex flex-col gap-1.5 rounded-md bg-[var(--color-bg-subtle)] p-2">
          {[0, 1, 2, 3, 4].map((row) => (
            <Skeleton key={row} className="h-16 w-full" />
          ))}
        </div>
      </div>
    </div>
  );
}
