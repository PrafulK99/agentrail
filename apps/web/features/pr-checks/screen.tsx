'use client';

import { PageSample } from '../tour/page-sample';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  PR_CHECK_CONCLUSIONS,
  prCheckConclusionSchema,
  type PrCheckSummary,
} from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { EmptyState } from '@agentrail/ui/components/empty-state';
import { FilterChip } from '@agentrail/ui/components/filter-chip';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { StackedColumnChart } from '@agentrail/ui/components/stacked-column-chart';
import {
  Table,
  TableBody,
  TableCell,
  TableFrame,
  TableHead,
  TableHeader,
  TableRow,
  TableRowLink,
} from '@agentrail/ui/components/table';
import type { PrCheckFilters } from '../../api/pr-checks/keys';
import {
  usePrCheckPages,
  useRecentPrChecks,
} from '../../api/pr-checks/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { LoadMore } from '../../components/feedback/load-more';
import { PageLoading } from '../../components/feedback/page-loading';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure } from '../../lib/api-error-message';
import { useOrganization } from '../../lib/organization-context';
import { routes } from '../../lib/routes';
import { useLocationSearch, useReplaceSearchParams } from '../../lib/url-state';
import { dateTime, timeAgo } from '../executions/format';
import { chartStart, checksPerDay, conclusionSeries } from './checks-per-day';
import { ConclusionPill } from './conclusion-pill';
import { aboutLabel, tooltips } from '../../copy/tooltips';
import { prChecksCopy as copy, reasonSentence, shortSha } from './copy';

export function PrChecksScreen() {
  const real = usePrCheckPages({});
  return (
    <PageSample
      pending={real.isPending}
      empty={
        real.isSuccess &&
        real.data.pages.every((page) => page.items.length === 0)
      }
    >
      <PrChecksScreenContent />
    </PageSample>
  );
}

function PrChecksScreenContent() {
  const { organization, workspace } = useOrganization();
  return (
    <div
      key={`${organization.id}:${workspace.id}`}
      className="mx-auto w-full max-w-[1280px] min-w-0"
    >
      <PrChecksPanel />
    </div>
  );
}

// A conclusion the API would refuse is ignored rather than sent.
function readFilters(params: Pick<URLSearchParams, 'get'>): PrCheckFilters {
  const conclusion = prCheckConclusionSchema.safeParse(
    params.get('conclusion'),
  );
  const repository = params.get('repository');
  return {
    ...(conclusion.success ? { conclusion: conclusion.data } : {}),
    ...(repository ? { repository } : {}),
  };
}

// Filters live in the URL, so a filtered view can be shared.
function PrChecksPanel() {
  const params = useLocationSearch();
  const replaceParams = useReplaceSearchParams();
  const filters = useMemo(() => readFilters(params), [params]);
  // The chart's first day, fixed while the page is open.
  const [since] = useState(() => chartStart(new Date()));
  const checks = usePrCheckPages(filters);
  const recent = useRecentPrChecks(filters, since);
  // The repositories to filter by: those of the last 14 days' checks, not
  // only the filtered ones, and of every row loaded.
  const recentEvery = useRecentPrChecks({}, since);
  const filtered =
    filters.conclusion !== undefined || filters.repository !== undefined;

  function write(next: PrCheckFilters) {
    replaceParams({
      conclusion: next.conclusion,
      repository: next.repository,
    });
  }

  if (checks.data === undefined) {
    return hasBlockingQueryError(checks) ? (
      <RequestError
        error={checks.error}
        message={readFailure(checks.error, copy.unavailable)}
        presentation="blocking"
        retry={() => void checks.refetch()}
      />
    ) : (
      <PageLoading label={copy.loading} presentation="table" />
    );
  }

  const rows = checks.data.pages.flatMap((page) => page.items);
  const repositories = [
    ...new Set(
      [...(recentEvery.data ?? []), ...rows].map((check) => check.repository),
    ),
  ];

  return (
    <div className="flex min-w-0 flex-col gap-6 pb-6">
      <div className="flex min-w-0 flex-col gap-2">
        <h1 className="text-2xl font-semibold">{copy.title}</h1>
        <p className="max-w-2xl text-sm leading-5 text-muted-foreground">
          {copy.description}
        </p>
      </div>
      {checks.isError ? (
        <RequestError
          error={checks.error}
          message={readFailure(checks.error, copy.refreshFailed)}
          presentation="refresh"
          retry={() => void checks.refetch()}
        />
      ) : null}
      {rows.length === 0 && !filtered ? (
        <EmptyState
          className="min-h-[362px] py-10"
          illustration={<RaccoonIllustration />}
          title={copy.empty}
          description={copy.emptyHint}
        />
      ) : (
        <>
          <ChecksPerDay recent={recent} />
          <Filters
            filters={filters}
            repositories={repositories}
            onChange={write}
          />
          <DraftedFiles repositories={repositories} />
          {rows.length === 0 ? (
            <EmptyState
              className="min-h-[280px] py-10"
              illustration={<RaccoonIllustration />}
              title={copy.noMatches}
              action={
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => write({})}
                >
                  {copy.clearFilters}
                </Button>
              }
            />
          ) : (
            <>
              <ChecksTable checks={rows} now={checks.dataUpdatedAt} />
              <LoadMore
                hasNextPage={checks.hasNextPage}
                isFetchingNextPage={checks.isFetchingNextPage}
                fetchNextPage={checks.fetchNextPage}
                label={copy.more}
                loadingLabel={copy.loadingMore}
              />
            </>
          )}
        </>
      )}
    </div>
  );
}

/**
 * The chart has its own read: while it loads it shows a skeleton of its
 * shape, a failed read says so with a retry, and cached days stay visible
 * while a refresh runs or after a refresh fails.
 */
function ChecksPerDay({
  recent,
}: {
  recent: ReturnType<typeof useRecentPrChecks>;
}) {
  return (
    <section className="flex flex-col gap-3 rounded-md border border-[var(--color-border-subtle)] bg-background p-4">
      <h2 className="flex items-baseline justify-between text-sm font-semibold">
        {copy.chartTitle}
        <span className="text-xs font-normal text-muted-foreground">
          {copy.chartWindow}
        </span>
      </h2>
      {recent.isError ? (
        <RequestError
          error={recent.error}
          message={readFailure(recent.error, copy.chartUnavailable)}
          presentation={hasBlockingQueryError(recent) ? 'inline' : 'refresh'}
          retry={() => void recent.refetch()}
        />
      ) : null}
      {recent.data !== undefined && !hasBlockingQueryError(recent) ? (
        <div data-tour="checks">
          <StackedColumnChart
            label={copy.chartLabel}
            points={checksPerDay(recent.data, new Date(recent.dataUpdatedAt))}
            series={conclusionSeries}
            formatValue={(value) => String(value)}
            className="h-48"
          />
        </div>
      ) : null}
      {recent.isPending ? (
        <div role="status">
          <span className="sr-only">{copy.chartLoading}</span>
          <Skeleton aria-hidden="true" className="h-48 w-full" />
        </div>
      ) : null}
    </section>
  );
}

function Filters({
  filters,
  repositories,
  onChange,
}: {
  filters: PrCheckFilters;
  repositories: readonly string[];
  onChange: (next: PrCheckFilters) => void;
}) {
  const none =
    filters.conclusion === undefined && filters.repository === undefined;
  return (
    <div
      role="group"
      aria-label={copy.filters}
      className="flex flex-wrap items-center gap-1.5"
    >
      <FilterChip pressed={none} onPressedChange={() => onChange({})}>
        {copy.all}
      </FilterChip>
      {PR_CHECK_CONCLUSIONS.map((conclusion) => (
        <span key={conclusion} className="inline-flex items-center gap-0.5">
          <FilterChip
            pressed={filters.conclusion === conclusion}
            onPressedChange={(pressed) =>
              onChange({
                ...filters,
                conclusion: pressed ? conclusion : undefined,
              })
            }
          >
            {copy.conclusions[conclusion]}
          </FilterChip>
          {conclusion === 'neutral' || conclusion === 'skipped' ? (
            <InfoTip label={aboutLabel(copy.conclusions[conclusion])}>
              {tooltips.prChecks[conclusion]}
            </InfoTip>
          ) : null}
        </span>
      ))}
      {repositories.map((repository) => (
        <FilterChip
          key={repository}
          pressed={filters.repository === repository}
          onPressedChange={(pressed) =>
            onChange({
              ...filters,
              repository: pressed ? repository : undefined,
            })
          }
        >
          {repository}
        </FilterChip>
      ))}
    </div>
  );
}

// One link per repository on the page to the check file drafted for it
// (product doc).
function DraftedFiles({ repositories }: { repositories: readonly string[] }) {
  return (
    <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-[13px]">
      <span className="inline-flex items-center gap-1 text-muted-foreground">
        {copy.draftedFiles}
        <InfoTip label={aboutLabel(copy.draftedFiles)}>
          {tooltips.prChecks.draftedFiles}
        </InfoTip>
      </span>
      {repositories.map((repository) => (
        <Link
          key={repository}
          href={routes.prCheckFile(repository)}
          className="underline-offset-2 hover:underline"
        >
          {copy.draftedFile(repository)}
        </Link>
      ))}
    </p>
  );
}

function ChecksTable({
  checks,
  now,
}: {
  checks: readonly PrCheckSummary[];
  now: number;
}) {
  return (
    <TableFrame>
      <Table>
        <TableHeader data-tour="comparison">
          <TableRow>
            <TableHead>{copy.repositoryColumn}</TableHead>
            <TableHead>{copy.pullRequestColumn}</TableHead>
            <TableHead>{copy.headColumn}</TableHead>
            <TableHead>{copy.conclusionColumn}</TableHead>
            <TableHead>{copy.whenColumn}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {checks.map((check) => {
            const reason = reasonSentence(check);
            return (
              <TableRow key={check.id}>
                <TableCell className="text-[13px] text-muted-foreground">
                  {check.repository}
                </TableCell>
                <TableCell className="max-w-[28rem] whitespace-normal">
                  <TableRowLink>
                    <Link
                      href={routes.prCheck(check.id)}
                      className="line-clamp-2 text-sm font-medium text-foreground"
                    >
                      {copy.pullRequest(check.prNumber, check.prTitle)}
                    </Link>
                  </TableRowLink>
                </TableCell>
                <TableCell className="font-mono text-[13px]">
                  {shortSha(check.headSha)}
                </TableCell>
                <TableCell className="whitespace-normal">
                  <div className="flex min-w-0 flex-col items-start gap-1">
                    <ConclusionPill check={check} />
                    {reason ? (
                      <span className="text-xs text-muted-foreground">
                        {reason}
                      </span>
                    ) : null}
                  </div>
                </TableCell>
                <TableCell className="text-[13px] text-muted-foreground">
                  <time
                    dateTime={check.checkedAt}
                    title={dateTime.format(new Date(check.checkedAt))}
                  >
                    {timeAgo(check.checkedAt, now)}
                  </time>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </TableFrame>
  );
}
