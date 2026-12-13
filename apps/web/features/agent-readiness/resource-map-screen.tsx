'use client';

import { useId, useState } from 'react';
import Link from 'next/link';
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import type { AgentReadinessResourceMap } from '@agentrail/contracts';
import { Alert, AlertDescription } from '@agentrail/ui/components/alert';
import { Badge } from '@agentrail/ui/components/badge';
import { Button } from '@agentrail/ui/components/button';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@agentrail/ui/components/collapsible';
import { EmptyState } from '@agentrail/ui/components/empty-state';
import { Input } from '@agentrail/ui/components/input';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { StatusPill } from '@agentrail/ui/components/status-pill';
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@agentrail/ui/components/tabs';
import { ApiError } from '../../api/errors';
import {
  useReadinessResourceMapHost,
  useReadinessResourceMapSummary,
  useReadinessScan,
} from '../../api/agent-readiness/queries';
import type { ResourceMapFilters } from '../../api/agent-readiness/requests';
import { hasBlockingQueryError } from '../../api/query-state';
import { LoadMore } from '../../components/feedback/load-more';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure } from '../../lib/api-error-message';
import { useOrganization } from '../../lib/organization-context';
import { routes } from '../../lib/routes';
import {
  useDebouncedSearch,
  useLocationSearch,
  useReplaceSearchParams,
} from '../../lib/url-state';
import { resourceMapCopy as copy, scanCopy } from './copy';
import { scanWhen } from './format';
import { ReadinessError } from './readiness-error';

type MapRow = AgentReadinessResourceMap['items'][number];
type HostGroup = AgentReadinessResourceMap['hosts'][number];

const TABS = ['all', 'fetched', 'not_fetched'] as const;
type Tab = (typeof TABS)[number];

const tabFetched = {
  all: undefined,
  fetched: true,
  not_fetched: false,
} as const satisfies Record<Tab, boolean | undefined>;

const tabCount = {
  all: 'all',
  fetched: 'fetched',
  not_fetched: 'notFetched',
} as const satisfies Record<Tab, keyof AgentReadinessResourceMap['counts']>;

export function ResourceMapScreen({ scanId }: { scanId: string }) {
  const { organization, workspace } = useOrganization();
  return (
    <div
      key={`${organization.id}:${workspace.id}`}
      className="mx-auto flex w-full max-w-[1280px] min-w-0 flex-col gap-4"
    >
      <StoredResourceMap scanId={scanId} />
    </div>
  );
}

// The tab and search live in the URL, so a view of the map can be shared;
// both are answered by the server.
function useMapFilters() {
  const params = useLocationSearch();
  const replace = useReplaceSearchParams();
  const tab = TABS.find((one) => one === params.get('pages')) ?? 'all';
  const q = params.get('q') ?? '';
  const [search, setSearch] = useDebouncedSearch(q, (next) =>
    replace({ q: next.trim() || undefined }),
  );
  return {
    tab,
    setTab: (next: Tab) =>
      replace({ pages: next === 'all' ? undefined : next }),
    search,
    setSearch,
    filters: {
      fetched: tabFetched[tab],
      q: q.trim(),
    } satisfies ResourceMapFilters,
  };
}

function StoredResourceMap({ scanId }: { scanId: string }) {
  const { tab, setTab, search, setSearch, filters } = useMapFilters();
  const summary = useReadinessResourceMapSummary(scanId, filters);
  const back = <BackToScan scanId={scanId} />;
  if (summary.isPending) {
    return (
      <>
        {back}
        <h1 className="text-xl font-semibold">{copy.title}</h1>
        <MapLoading />
      </>
    );
  }
  if (hasBlockingQueryError(summary) || !summary.data) {
    // 400: not a scan id; 404: no such scan here; 409: the scan did not
    // finish, so it has no result.
    const missing =
      summary.error instanceof ApiError &&
      [400, 404, 409].includes(summary.error.status);
    return (
      <ReadinessError
        title={missing ? copy.missing : copy.unavailable}
        description={
          missing ? copy.missingDescription : copy.unavailableDescription
        }
        error={summary.error}
        {...(missing ? {} : { retry: () => void summary.refetch() })}
      />
    );
  }
  const map = summary.data;
  const shownPages = map.hosts.reduce((sum, group) => sum + group.pages, 0);
  return (
    <>
      {back}
      <h1 className="text-xl font-semibold">{copy.title}</h1>
      {summary.isError ? (
        <RequestError
          error={summary.error}
          message={readFailure(summary.error, copy.refreshFailed)}
          presentation="refresh"
          retry={() => void summary.refetch()}
        />
      ) : null}
      {map.graphComplete ? null : (
        <Alert>
          <AlertDescription>{copy.incomplete}</AlertDescription>
        </Alert>
      )}
      <Tabs
        value={tab}
        onValueChange={(value) => {
          const next = TABS.find((one) => one === value);
          if (next) setTab(next);
        }}
        className="flex min-w-0 flex-col gap-3"
      >
        <TabsList
          aria-label={copy.pages}
          className="w-full justify-start border-b"
        >
          {TABS.map((one) => (
            <TabsTrigger
              key={one}
              value={one}
              count={map.counts[tabCount[one]]}
            >
              {copy.tabs[one]}
            </TabsTrigger>
          ))}
        </TabsList>
        <div className="flex items-center justify-between gap-3">
          <Input
            type="search"
            controlSize="compact"
            className="w-72"
            placeholder={copy.search}
            aria-label={copy.search}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <span className="text-[13px] text-muted-foreground tabular-nums">
            {copy.shown(shownPages, map.counts.all)}
          </span>
        </div>
        <TabsContent value={tab} className="flex flex-col gap-3">
          {map.counts.all === 0 && !filters.q ? (
            <EmptyState
              illustration={<RaccoonIllustration />}
              title={copy.noPages}
            />
          ) : map.hosts.length === 0 ? (
            <EmptyState
              illustration={<RaccoonIllustration />}
              title={copy.noMatch}
            />
          ) : (
            map.hosts.map((group, index) => (
              <HostSection
                // A new filter starts each group over.
                key={`${group.host}:${tab}:${filters.q}`}
                scanId={scanId}
                group={group}
                filters={filters}
                startOpen={index === 0}
              />
            ))
          )}
        </TabsContent>
      </Tabs>
    </>
  );
}

// Back to the scan, by its date once the scan's own read answers.
function BackToScan({ scanId }: { scanId: string }) {
  const detail = useReadinessScan(scanId);
  const scan = detail.data?.scan;
  return (
    <Link
      href={routes.agentReadinessScan(scanId)}
      className="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
    >
      <ChevronLeft aria-hidden="true" className="size-4" />
      {scan ? scanCopy.title(scanWhen(scan)) : copy.backToScan}
    </Link>
  );
}

function groupFacts(group: HostGroup) {
  const fetched =
    group.fetched === group.pages
      ? copy.allFetched
      : group.fetched === 0
        ? copy.noneFetched
        : copy.someFetched(group.fetched);
  return `${copy.pageCount(group.pages)} · ${fetched}`;
}

// One host's pages, read when the group opens, a page of rows at a time.
function HostSection({
  scanId,
  group,
  filters,
  startOpen,
}: {
  scanId: string;
  group: HostGroup;
  filters: ResourceMapFilters;
  startOpen: boolean;
}) {
  const [open, setOpen] = useState(startOpen);
  const pages = useReadinessResourceMapHost(scanId, group.host, filters, open);
  const rows = pages.data?.pages.flatMap((page) => page.items) ?? [];
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="min-w-0 rounded-md border"
    >
      <CollapsibleTrigger className="flex w-full items-center gap-2 px-4 py-3 text-left hover:bg-[var(--color-bg-surface-2)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]">
        <Chevron
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground"
        />
        <span className="min-w-0 truncate font-mono text-[13px] font-medium">
          {group.host}
        </span>
        <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
          {groupFacts(group)}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="flex flex-col gap-2 border-t px-4 py-3">
          {pages.isPending ? (
            <div role="status" className="flex flex-col gap-2">
              <span className="sr-only">{copy.loading}</span>
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
            </div>
          ) : null}
          {pages.isError ? (
            <RequestError
              error={pages.error}
              message={readFailure(pages.error, copy.refreshFailed)}
              retry={() => void pages.refetch()}
            />
          ) : null}
          {rows.length > 0 ? (
            <ul className="flex flex-col">
              {rows.map((row) => (
                <PageRow
                  key={JSON.stringify([row.url, row.resourceId])}
                  row={row}
                />
              ))}
            </ul>
          ) : null}
          <LoadMore
            hasNextPage={pages.hasNextPage}
            isFetchingNextPage={pages.isFetchingNextPage}
            fetchNextPage={pages.fetchNextPage}
            label={copy.more}
            loadingLabel={copy.loadingMore}
          />
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

// The page's path on its host, with any query.
function pathOf(row: MapRow) {
  if (row.url === null) return row.resourceId ?? '';
  const url = new URL(row.url);
  return `${url.pathname}${url.search}`;
}

// A page, whether the scan fetched it, and what it links to, opened on demand.
function PageRow({ row }: { row: MapRow }) {
  const [open, setOpen] = useState(false);
  const linksId = useId();
  return (
    <li className="flex min-w-0 flex-col border-b border-[var(--color-border-subtle)] py-2 last:border-b-0">
      <div className="flex min-w-0 items-center gap-3 text-[13px]">
        <span
          className="min-w-0 flex-1 truncate font-mono"
          title={row.url ?? row.resourceId ?? undefined}
        >
          {pathOf(row)}
        </span>
        <StatusPill tone={row.fetched ? 'success' : 'neutral'}>
          {row.fetched ? copy.fetched : copy.notFetched}
        </StatusPill>
        <span className="w-36 shrink-0 text-right text-xs text-muted-foreground">
          {copy.linkCount(row.links.length)}
          {row.links.length > 0 ? (
            <>
              {' · '}
              <Button
                type="button"
                variant="link"
                className="h-auto p-0 text-xs"
                aria-expanded={open}
                aria-controls={linksId}
                onClick={() => setOpen(!open)}
              >
                {open ? copy.hideLinks : copy.showLinks}
              </Button>
            </>
          ) : null}
        </span>
      </div>
      {open ? (
        <ul
          id={linksId}
          className="mt-2 flex flex-col gap-1 pl-3 text-[13px] whitespace-normal"
        >
          {row.links.map((link) => (
            <li
              key={JSON.stringify([link.url, link.resourceId, link.relation])}
              className="flex items-center gap-2"
            >
              <Badge variant="label">{copy.relations[link.relation]}</Badge>
              <span className="break-all">{link.url ?? link.resourceId}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}

function MapLoading() {
  return (
    <div role="status" className="flex flex-col gap-3">
      <span className="sr-only">{copy.loading}</span>
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-8 w-72" />
      <Skeleton className="h-12 w-full" />
      <Skeleton className="h-12 w-full" />
    </div>
  );
}
