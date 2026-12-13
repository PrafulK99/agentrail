'use client';
import { useState } from 'react';
import Link from 'next/link';
import { LoadingSkeleton } from '@agentrail/ui/components/loading-skeleton';
import { Button } from '@agentrail/ui/components/button';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { useAnalyticsReport } from '../../api/simulation-analytics/queries';
import { RequestError } from '../../components/feedback/request-error';
import { routes } from '../../lib/routes';
import { periodWindow } from '../simulation-analytics/period';
import { totalAtcr, totalReach } from '../simulation-analytics/measures';
import { RateValue } from '../simulation-analytics/section';
import { aboutLabel, tooltips } from '../../copy/tooltips';
import { workflowCopy as copy } from './copy';

export function WorkflowResults({ workflowId }: { workflowId: string }) {
  const [window] = useState(() => periodWindow('month', new Date()));
  const query = useAnalyticsReport({
    from: window.from.toISOString(),
    interval: window.interval,
    workflowId,
    mcpSetting: 'found',
    metrics: ['reach', 'got_it_done'],
  });
  const report = query.data;
  const reach = report ? totalReach(report.metrics) : undefined;
  const completion = report ? totalAtcr(report.metrics) : undefined;
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <InfoTip label={copy.resultsAbout}>
          <span className="flex flex-col gap-1">
            <span className="font-medium">{copy.resultsTitle}</span>
            <span>{copy.resultsPeriod}</span>
            <span>{copy.resultsHint}</span>
          </span>
        </InfoTip>
        <Button variant="ghost" size="sm" asChild>
          <Link href={routes.workflowAnalytics(workflowId)}>
            {copy.openInAnalytics}
          </Link>
        </Button>
      </div>
      {query.isError ? (
        <RequestError error={query.error} retry={() => void query.refetch()} />
      ) : null}
      {!report && query.isPending ? (
        <LoadingSkeleton label={copy.loadingResults} presentation="summary" />
      ) : null}
      {report ? (
        <>
          <dl className="grid grid-cols-2 overflow-hidden rounded-md border">
            <div className="border-r p-4">
              <dt className="flex items-center gap-1 text-xs text-muted-foreground">
                {copy.reachedTheJob}
                <InfoTip label={aboutLabel(copy.reachedTheJob)}>
                  {tooltips.glossary.reachedJob}
                </InfoTip>
              </dt>
              <dd className="mt-2 text-lg font-semibold">
                {reach && reach.measure.pooled.runs > 0
                  ? copy.ofJudged(
                      reach.measure.pooled.showed,
                      reach.measure.pooled.runs,
                    )
                  : '–'}
              </dd>
            </div>
            <div className="p-4">
              <dt className="flex items-center gap-1 text-xs text-muted-foreground">
                {copy.completedTheJob}
                <InfoTip label={aboutLabel(copy.completedTheJob)}>
                  {tooltips.workflows.gotItDone}
                </InfoTip>
              </dt>
              <dd className="mt-2">
                {completion &&
                completion.measure.rate !== null &&
                completion.measure.pooled.runs > 0 ? (
                  <RateValue measure={completion.measure} size="lg" />
                ) : (
                  <span className="text-lg font-semibold">–</span>
                )}
              </dd>
            </div>
          </dl>
          {!completion ||
          completion.measure.rate === null ||
          completion.measure.pooled.runs === 0 ? (
            <p className="text-sm text-muted-foreground">{copy.noResultsYet}</p>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
