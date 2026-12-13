'use client';

import { Card } from '@agentrail/ui/components/card';
import { EmptyState } from '@agentrail/ui/components/empty-state';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure } from '../../lib/api-error-message';
import { useOrganization } from '../../lib/organization-context';
import type { AnalyticsRange } from './filters';
import { useCompetitorWorkspace } from './use-competitor-workspace';
import { competitorCopy as copy } from './competitor-copy';
import { CompetitorScoreboard } from './competitor-scoreboard';

export function CompetitorScreen({
  range,
  now,
  params,
}: {
  range: AnalyticsRange;
  now: Date;
  params: URLSearchParams;
}) {
  const { organization, workspace } = useOrganization();
  return (
    <CompetitorWorkspace
      key={`${organization.id}:${workspace.id}`}
      range={range}
      now={now}
      params={params}
    />
  );
}

function CompetitorWorkspace({
  range,
  now,
  params,
}: {
  range: AnalyticsRange;
  now: Date;
  params: URLSearchParams;
}) {
  const {
    from,
    to,
    context,
    report,
    loading,
    first,
    brands,
    shown,
    hidden,
    showInactive,
    setShowInactive,
    sort,
    setSort,
    reasons,
  } = useCompetitorWorkspace(range, now, params);
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {context.isError ? (
        <RequestError
          error={context.error}
          retry={() => void context.refetch()}
        />
      ) : null}
      {loading ? <CompetitorSkeleton /> : null}
      {report.isError && !report.isFetchNextPageError ? (
        <RequestError
          error={report.error}
          message={readFailure(report.error, copy.unavailable)}
          retry={() => void report.refetch()}
          presentation={first ? 'refresh' : 'blocking'}
        />
      ) : null}
      {first && brands.length === 0 ? (
        <EmptyState
          className="min-h-[280px] py-10"
          illustration={<RaccoonIllustration />}
          title={copy.empty}
        />
      ) : null}
      {first && brands.length > 0 ? (
        <CompetitorScoreboard
          report={first}
          brands={shown}
          hidden={hidden}
          showInactive={showInactive}
          setShowInactive={setShowInactive}
          sort={sort}
          setSort={setSort}
          reasons={reasons}
          from={from}
          to={to}
        />
      ) : null}
    </div>
  );
}

/** The loading shape: the big picture with its numbers, then the table. */
function CompetitorSkeleton() {
  return (
    <div role="status" className="flex flex-col gap-4">
      <span className="sr-only">{copy.loading}</span>
      <Card className="gap-0 py-0" aria-hidden="true">
        <div className="flex flex-col gap-4 px-8 py-7">
          <Skeleton className="h-3 w-28" />
          <Skeleton className="h-8 w-2/3" />
          <Skeleton className="h-4 w-1/2" />
        </div>
        <div className="grid grid-cols-2 gap-px border-t border-foreground/10 bg-foreground/10 xl:grid-cols-4">
          {[0, 1, 2, 3].map((key) => (
            <div key={key} className="flex flex-col gap-2 bg-card px-5 py-4">
              <Skeleton className="h-3 w-24" />
              <Skeleton className="h-8 w-20" />
              <Skeleton className="h-3 w-32" />
            </div>
          ))}
        </div>
      </Card>
      <Card size="sm" className="gap-3 px-4" aria-hidden="true">
        <Skeleton className="h-4 w-40" />
        {[0, 1, 2, 3].map((row) => (
          <Skeleton key={row} className="h-10 w-full" />
        ))}
      </Card>
    </div>
  );
}
