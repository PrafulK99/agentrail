'use client';

import Link from 'next/link';
import { ArrowRight, Check } from 'lucide-react';
import { LogoMark } from '@agentrail/ui/components/logo-mark';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { usePeoplePage } from '../../api/members/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { useSettingsOverview } from '../../api/settings-overview/queries';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure } from '../../lib/api-error-message';
import { logoDevUrl } from '../../lib/logo-dev';
import { useOrganization } from '../../lib/organization-context';
import { settingsCopy as copy } from './copy';
import { overviewRows, type OverviewRow } from './overview-model';

// The active member count, from the people read every role may make.
const ACTIVE_MEMBERS = {
  status: 'active',
  sort: 'name',
  limit: 1,
} as const;

/**
 * What in this workspace needs someone, with a jump to fix it. The setup
 * counts answer Admins only, so a Member's Overview never asks for them and
 * shows the workspace and the areas that are theirs.
 */
export function OverviewScreen() {
  const { role } = useOrganization();
  const admin = role === 'admin';
  const overview = useSettingsOverview(admin);
  const blocked = hasBlockingQueryError(overview);
  const retry = () => void overview.refetch();
  return (
    <div className="flex min-w-0 flex-col gap-8">
      <WorkspaceHeader admin={admin} />
      {admin && blocked ? (
        <RequestError
          error={overview.error}
          message={readFailure(overview.error, copy.overviewUnavailable)}
          presentation="blocking"
          retry={retry}
        />
      ) : admin && overview.data === undefined ? (
        <OverviewLoading />
      ) : (
        <>
          {admin && overview.isError ? (
            <RequestError
              error={overview.error}
              message={readFailure(overview.error, copy.overviewRefreshFailed)}
              presentation="refresh"
              retry={retry}
            />
          ) : null}
          <OverviewSections rows={overviewRows(overview.data)} />
        </>
      )}
    </div>
  );
}

function WorkspaceHeader({ admin }: { admin: boolean }) {
  const { organization, workspace } = useOrganization();
  const people = usePeoplePage(ACTIVE_MEMBERS);
  const domain = workspace.normalizedDomain;
  const members = people.isError ? undefined : people.data?.counts.active;
  return (
    <header className="flex min-w-0 items-center gap-4">
      <span className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-[var(--color-bg-brand)] text-[var(--color-text-on-brand)]">
        <LogoMark
          src={logoDevUrl(domain, 64)}
          name={organization.name}
          className="size-12 [&>span]:bg-transparent [&>span]:text-lg [&>span]:font-semibold [&>span]:text-[var(--color-text-on-brand)]"
        />
      </span>
      <div className="flex min-w-0 flex-col gap-0.5">
        <h2 className="truncate text-xl leading-7 font-semibold tracking-tight text-foreground">
          {organization.name}
        </h2>
        <div className="flex min-w-0 items-center gap-1 text-[13px] text-muted-foreground">
          {people.isPending ? (
            <span role="status" className="inline-flex items-center gap-1">
              <span className="sr-only">{copy.loadingOverview}</span>
              <Skeleton aria-hidden="true" className="h-4 w-56" />
            </span>
          ) : (
            <span className="truncate">
              {copy.workspaceFacts(domain, members)} ·{' '}
              {admin ? copy.youAre.admin : copy.youAre.member}
            </span>
          )}
        </div>
      </div>
    </header>
  );
}

function OverviewSections({ rows }: { rows: ReturnType<typeof overviewRows> }) {
  return (
    <>
      {rows.needsYou.length > 0 ? (
        <section aria-labelledby="settings-needs-you" className="flex flex-col">
          <h3
            id="settings-needs-you"
            className="flex items-baseline gap-2.5 pb-2.5 text-xs font-medium text-muted-foreground"
          >
            <span>{copy.needsYouHeading}</span>{' '}
            <span className="font-numeric tabular-nums">
              {rows.needsYou.length}
            </span>
          </h3>
          <ul className="divide-y divide-[var(--color-border-subtle)] border-y border-[var(--color-border-subtle)]">
            {rows.needsYou.map((row) => (
              <NeedsYouRow key={row.area} row={row} />
            ))}
          </ul>
        </section>
      ) : null}
      <section aria-labelledby="settings-all-set" className="flex flex-col">
        <h3
          id="settings-all-set"
          className="pb-2.5 text-xs font-medium text-muted-foreground"
        >
          {copy.allSet}
        </h3>
        <ul className="divide-y divide-[var(--color-border-subtle)] border-y border-[var(--color-border-subtle)]">
          {rows.allSet.map((row) => (
            <AllSetRow key={row.area} row={row} />
          ))}
        </ul>
      </section>
    </>
  );
}

function NeedsYouRow({ row }: { row: OverviewRow }) {
  return (
    <li>
      <Link
        href={row.href}
        className="group grid grid-cols-[9rem_minmax(0,1fr)_auto] items-center gap-4 py-3.5 transition-colors hover:bg-[var(--color-bg-highlight)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
      >
        <span className="truncate text-sm font-semibold text-foreground">
          {row.title}
        </span>
        <span className="truncate text-sm text-muted-foreground">
          {row.detail}
        </span>
        <span className="inline-flex shrink-0 items-center gap-1 text-sm font-medium text-foreground underline-offset-4 group-hover:underline">
          {row.action}
          <ArrowRight aria-hidden="true" className="size-3.5" />
        </span>
      </Link>
    </li>
  );
}

function AllSetRow({ row }: { row: OverviewRow }) {
  return (
    <li>
      <Link
        href={row.href}
        className="grid grid-cols-[9rem_minmax(0,1fr)_auto] items-center gap-4 py-3.5 transition-colors hover:bg-[var(--color-bg-highlight)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
      >
        <span className="truncate text-sm font-semibold text-foreground">
          {row.title}
        </span>
        <span className="truncate text-sm text-muted-foreground">
          {row.detail}
        </span>
        <span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
          <Check
            aria-hidden="true"
            className="size-3.5 shrink-0 text-[var(--color-text-success)]"
          />
          {row.status}
        </span>
      </Link>
    </li>
  );
}

function OverviewLoading() {
  return (
    <div role="status" className="flex flex-col gap-3">
      <span className="sr-only">{copy.loadingOverview}</span>
      <Skeleton aria-hidden="true" className="h-4 w-24" />
      <div className="flex flex-col divide-y divide-[var(--color-border-subtle)] border-y border-[var(--color-border-subtle)]">
        {[0, 1, 2, 3].map((row) => (
          <div
            key={row}
            aria-hidden="true"
            className="grid grid-cols-[9rem_minmax(0,1fr)_auto] items-center gap-4 py-3.5"
          >
            <Skeleton className="h-4 w-20" />
            <Skeleton className="h-4 w-56" />
            <Skeleton className="h-4 w-20" />
          </div>
        ))}
      </div>
    </div>
  );
}
