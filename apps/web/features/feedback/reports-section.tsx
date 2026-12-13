'use client';

import { ChevronDown } from 'lucide-react';
import type { FeedbackProject, FeedbackReport } from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { Button } from '@agentrail/ui/components/button';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@agentrail/ui/components/collapsible';
import { DetailItem, DetailList } from '@agentrail/ui/components/detail-list';
import { useFeedbackReportPages } from '../../api/feedback/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { EmptyState } from '@agentrail/ui/components/empty-state';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import { LoadMore } from '../../components/feedback/load-more';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure } from '../../lib/api-error-message';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { aboutLabel, tooltips } from '../../copy/tooltips';
import { feedbackCopy as copy } from './copy';
import { dateTime } from './format';

const OUTCOME_BADGE = {
  succeeded: 'success',
  friction: 'warning',
  blocked: 'error',
} as const;

// The project's reports, newest first and read-only.
export function ReportsSection({
  project,
  onSetUp,
}: {
  project: FeedbackProject;
  onSetUp: () => void;
}) {
  const pages = useFeedbackReportPages(project.id);
  const blocked = hasBlockingQueryError(pages);
  const reports = blocked
    ? []
    : (pages.data?.pages.flatMap((page) => page.items) ?? []);

  return (
    <section className="flex flex-col gap-4">
      {pages.isError ? (
        <RequestError
          error={pages.error}
          message={readFailure(
            pages.error,
            blocked ? copy.reportsUnavailable : copy.reportsRefreshFailed,
          )}
          presentation={blocked ? 'blocking' : 'refresh'}
          retry={() => void pages.refetch()}
        />
      ) : null}
      {pages.isPending ? <ReportsSkeleton /> : null}
      {pages.isSuccess && reports.length === 0 ? (
        <EmptyState
          className="min-h-[280px] py-10"
          illustration={<RaccoonIllustration />}
          title={copy.noReports}
          description={copy.noReportsHint}
          action={
            <Button type="button" onClick={onSetUp}>
              {copy.setUpInvitations}
            </Button>
          }
        />
      ) : null}
      {reports.length > 0 ? (
        <ul className="flex flex-col divide-y border-y">
          {reports.map((report) => (
            <ReportRow key={report.id} report={report} />
          ))}
        </ul>
      ) : null}
      <LoadMore
        hasNextPage={pages.hasNextPage && !blocked}
        isFetchingNextPage={pages.isFetchingNextPage}
        fetchNextPage={pages.fetchNextPage}
        label={copy.moreReports}
        loadingLabel={copy.loadingMore}
      />
    </section>
  );
}

const reportPlaceholders = [0, 1, 2] as const;

function ReportsSkeleton() {
  return (
    <div role="status" className="flex flex-col divide-y border-y">
      <span className="sr-only">{copy.reportsLoading}</span>
      {reportPlaceholders.map((row) => (
        <div key={row} aria-hidden="true" className="flex flex-col gap-2 py-3">
          <Skeleton className="h-3 w-40" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-4/5" />
        </div>
      ))}
    </div>
  );
}

function ReportRow({ report }: { report: FeedbackReport }) {
  return (
    <li>
      <Collapsible className="group/report flex flex-col gap-2 py-3">
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-muted-foreground">
            {dateTime.format(new Date(report.receivedAt))}
          </span>
          {report.outcome ? (
            <Badge variant={OUTCOME_BADGE[report.outcome]}>
              {copy.outcome(report.outcome)}
            </Badge>
          ) : null}
          {report.category ? (
            <Badge variant="outline">{copy.category(report.category)}</Badge>
          ) : null}
          <Badge
            variant={report.provenance === 'unverified' ? 'neutral' : 'success'}
          >
            {copy.provenanceLabel(report.provenance)}
          </Badge>
          {report.test ? (
            <Badge variant="outline">{copy.testBadge}</Badge>
          ) : null}
          {report.repeatCount > 0 ? (
            <span className="text-muted-foreground">
              {copy.repeats(report.repeatCount)}
            </span>
          ) : null}
        </div>
        {/* The agent's words, shown as text and never as markup. */}
        <blockquote className="border-l-2 pl-3 text-[13px] whitespace-pre-wrap">
          {report.observation}
        </blockquote>
        <CollapsibleTrigger
          aria-label={copy.detailsLabel(
            dateTime.format(new Date(report.receivedAt)),
          )}
          className="flex cursor-pointer items-center gap-1 self-start text-xs text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        >
          <ChevronDown
            aria-hidden="true"
            className="size-3.5 transition-transform group-data-[state=closed]/report:-rotate-90"
          />
          {copy.details}
        </CollapsibleTrigger>
        <CollapsibleContent>
          <ReportDetails report={report} />
        </CollapsibleContent>
      </Collapsible>
    </li>
  );
}

// What the sender said about itself is labelled as such; what
// Agentrail knows — how it arrived and who signed it — is not.
function ReportDetails({ report }: { report: FeedbackReport }) {
  const said = [
    { label: copy.goal, value: report.goal, tip: undefined },
    { label: copy.reference, value: report.reference, tip: undefined },
    {
      label: copy.productVersion,
      value: report.productVersion,
      tip: undefined,
    },
    {
      label: copy.requestReference,
      value: report.requestReference,
      tip: undefined,
    },
    {
      label: copy.invite,
      value: report.invite,
      tip: tooltips.glossary.placement,
    },
    {
      label: `${copy.agent} (${copy.selfReported})`,
      value: report.agent,
      tip: undefined,
    },
    {
      label: `${copy.surfaceLabel} (${copy.selfReported})`,
      value: report.surface ? copy.surface(report.surface) : null,
      tip: undefined,
    },
  ].flatMap((item) => (item.value === null ? [] : [item]));
  const metadata = Object.entries(report.metadata ?? {});
  return (
    <DetailList>
      {said.map((item) => (
        <DetailItem
          key={item.label}
          label={item.label}
          labelTip={
            item.tip === undefined ? undefined : (
              <InfoTip label={aboutLabel(item.label)}>{item.tip}</InfoTip>
            )
          }
        >
          <p className="whitespace-pre-wrap">{item.value}</p>
        </DetailItem>
      ))}
      <DetailItem label={copy.route}>
        {copy.routeLabel(report.route)}
      </DetailItem>
      <DetailItem
        label={copy.provenance}
        labelTip={
          tooltips.feedbackProvenance[report.provenance] ===
          undefined ? undefined : (
            <InfoTip
              label={aboutLabel(copy.provenanceLabel(report.provenance))}
            >
              {tooltips.feedbackProvenance[report.provenance]}
            </InfoTip>
          )
        }
      >
        {copy.provenanceLabel(report.provenance)}
      </DetailItem>
      {report.redactions.length > 0 ? (
        <DetailItem label={copy.redactions}>
          {copy.redactionsList(report.redactions)}
        </DetailItem>
      ) : null}
      {metadata.length > 0 ? (
        <DetailItem label={copy.metadata}>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 font-mono text-xs">
            {metadata.map(([key, value]) => (
              <div key={key} className="contents">
                <dt className="text-muted-foreground">{key}</dt>
                <dd className="break-all">{String(value)}</dd>
              </div>
            ))}
          </dl>
        </DetailItem>
      ) : null}
    </DetailList>
  );
}
