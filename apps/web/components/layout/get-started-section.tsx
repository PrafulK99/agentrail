'use client';

import { useState } from 'react';
import type { OrganizationRole } from '@agentrail/contracts';
import Link from 'next/link';
import { ChevronDown, ChevronUp } from 'lucide-react';
import {
  Collapsible,
  CollapsibleContent,
} from '@agentrail/ui/components/collapsible';
import { Badge } from '@agentrail/ui/components/badge';
import { CountBadge } from '@agentrail/ui/components/count-badge';
import { ProgressRing } from '@agentrail/ui/components/progress-ring';
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from '@agentrail/ui/components/sidebar';
import { useGetStartedChecklist } from '../../api/get-started/queries';
import { RequestError } from '../feedback/request-error';
import { getStartedCopy as copy } from '../../features/get-started/copy';
import {
  checklistView,
  stepDestination,
  type ChecklistView,
} from '../../features/get-started/model';
import { STATUS } from '../../features/get-started/status';
import { StepMark } from '../../features/get-started/step-mark';
import { readFailure } from '../../lib/api-error-message';
import { useOrganization } from '../../lib/organization-context';
import { routes } from '../../lib/routes';

/**
 * The Get started checklist above the account row. Like the Setup
 * group it starts closed, opens on the Get started page, and remembers
 * nothing between page loads. In icon mode it is one ring whose tooltip gives
 * the count, and the ring opens the Get started page without expanding the
 * sidebar.
 *
 * The name opens the Get started page. A chevron expands and collapses the
 * step list. The card stays until every step that applies is done,
 * and a recorded close does not remove it sooner.
 *
 * Before the first read it renders nothing, not a skeleton (owner,
 * 2026-11-17): a workspace that has finished would see one flash and vanish
 * on every load.
 */
export function GetStartedSection({
  collapsed,
  activeHref,
}: {
  collapsed: boolean;
  activeHref: string | null;
}) {
  const { role } = useOrganization();
  const checklist = useGetStartedChecklist();
  const onPage = activeHref === routes.getStarted;
  const [open, setOpen] = useCardOpen(activeHref, onPage);

  if (checklist.data === undefined && !checklist.isError) return null;
  const view =
    checklist.data === undefined
      ? undefined
      : checklistView(checklist.data, role);
  if (view?.visible === false) return null;

  const header = headerOf(view);
  return (
    <Collapsible
      open={!collapsed && open}
      onOpenChange={setOpen}
      className="group/get-started flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      <SidebarMenu className="hidden group-data-[collapsible=icon]:flex">
        <SidebarMenuItem>
          <SidebarMenuButton
            asChild
            isActive={onPage}
            tooltip={{
              children: header.tooltip,
              className: 'hidden min-[1024px]:inline-flex',
            }}
          >
            <Link href={routes.getStarted} aria-label={header.label}>
              <ProgressRing value={header.progress} />
            </Link>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
      <div className="flex min-h-0 flex-col gap-2.5 overflow-hidden rounded-md border border-[var(--color-border-subtle)] bg-sidebar p-2 group-data-[collapsible=icon]:hidden">
        <div className="flex items-center gap-2">
          <Link
            href={routes.getStarted}
            aria-label={header.label}
            onClick={() => setOpen(true)}
            className="min-w-0 flex-1 truncate rounded-sm text-sm font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {copy.navigation}
          </Link>
          {view !== undefined && view.attention > 0 ? (
            <CountBadge>{view.attention}</CountBadge>
          ) : null}
          <button
            type="button"
            aria-label={open ? copy.collapse : copy.expand}
            onClick={() => setOpen(!open)}
            className="grid size-6 shrink-0 place-items-center rounded-sm text-[var(--color-icon-secondary)] outline-none hover:bg-[var(--color-bg-surface-2)] focus-visible:ring-2 focus-visible:ring-ring"
          >
            {open ? (
              <ChevronDown aria-hidden="true" className="size-3.5" />
            ) : (
              <ChevronUp aria-hidden="true" className="size-3.5" />
            )}
          </button>
        </div>
        {view === undefined ? null : (
          <div className="flex items-center gap-2">
            <div
              aria-hidden="true"
              className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-[var(--color-border-strong)]"
            >
              <div
                className="h-full w-full origin-left bg-foreground motion-safe:transition-transform motion-safe:duration-500 motion-reduce:transition-none"
                style={{ transform: `scaleX(${String(header.progress)})` }}
              />
            </div>
            <span
              key={view.done}
              className="shrink-0 text-xs text-muted-foreground tabular-nums motion-safe:animate-in motion-safe:fade-in motion-safe:duration-200"
            >
              {copy.sidebarFraction(view.done, view.total)}
            </span>
          </div>
        )}
        <CollapsibleContent className="min-h-0">
          {view === undefined ? (
            <RequestError
              error={checklist.error}
              message={readFailure(checklist.error, copy.sidebarUnavailable)}
              retry={() => void checklist.refetch()}
            />
          ) : (
            <StepRows view={view} role={role} />
          )}
        </CollapsibleContent>
      </div>
    </Collapsible>
  );
}

// Closed at first; opened by arriving on the Get started page.
function useCardOpen(activeHref: string | null, onPage: boolean) {
  const [open, setOpen] = useState(onPage);
  const [tracked, setTracked] = useState(activeHref);
  if (activeHref !== tracked) {
    setTracked(activeHref);
    if (onPage) setOpen(true);
  }
  return [open, setOpen] as const;
}

/** The header's ring, name and tooltip; before a first answer, just the name. */
function headerOf(view: ChecklistView | undefined) {
  if (view === undefined)
    return { progress: 0, label: copy.navigation, tooltip: copy.navigation };
  return {
    // A view shown here has a step to do, so its total is never 0.
    progress: view.done / view.total,
    label: copy.sidebarLabel(view.done, view.total, view.attention),
    tooltip: copy.sidebarTooltip(view.done, view.total),
  };
}

/** Every step, in checklist order. One that does not apply carries a badge. */
function StepRows({
  view,
  role,
}: {
  view: ChecklistView;
  role: OrganizationRole;
}) {
  return (
    <ul
      aria-label={copy.sidebarSteps}
      className="flex max-h-44 flex-col gap-px overflow-y-auto rounded-md bg-[var(--color-bg-subtle)] p-1 [scrollbar-color:var(--color-border-strong)_transparent] [scrollbar-width:thin] [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-[var(--color-border-strong)] [&::-webkit-scrollbar-track]:bg-transparent"
    >
      {view.steps.map((row) => {
        const aside =
          row.applies === 'no'
            ? copy.notNeeded
            : row.applies === 'waiting_on_research'
              ? copy.pendingResearch
              : null;
        return (
          <li key={row.id}>
            <Link
              href={stepDestination(row, role) ?? routes.getStartedStep(row.id)}
              aria-label={copy.sidebarStep(
                copy.steps[row.id].title,
                aside ?? STATUS[row.state],
              )}
              className="flex items-start gap-2 rounded-sm px-1.5 py-1 text-[13px] text-[var(--color-text-secondary)] outline-none hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              <StepMark status={STATUS[row.state]} className="mt-0.5" />
              <span className="grid min-w-0">
                <span className="truncate">{copy.steps[row.id].title}</span>
                {aside ? (
                  <Badge variant="neutral" className="mt-0.5 h-4 px-1">
                    {aside}
                  </Badge>
                ) : null}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
