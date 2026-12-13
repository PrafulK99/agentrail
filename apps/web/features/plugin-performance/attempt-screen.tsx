'use client';
import Link from 'next/link';
import { Button } from '@agentrail/ui/components/button';
import { LoadingSkeleton } from '@agentrail/ui/components/loading-skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@agentrail/ui/components/table';
import { useAttemptEvidence } from '../../api/plugin-performance/queries';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure } from '../../lib/api-error-message';
import { routes } from '../../lib/routes';
import { useOrganization } from '../../lib/organization-context';
import { Freshness } from './attempts';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { aboutLabel, tooltips } from '../../copy/tooltips';
import { performanceCopy as copy, performanceDate } from './copy';
export function AttemptScreen({ id }: { id: string }) {
  const { organization, workspace } = useOrganization();
  return (
    <AttemptDetail key={`${organization.id}:${workspace.id}:${id}`} id={id} />
  );
}
function AttemptDetail({ id }: { id: string }) {
  const query = useAttemptEvidence(id);
  const view = query.data?.pages[0];
  return (
    <div className="mx-auto flex w-full max-w-[1280px] min-w-0 flex-col gap-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">{copy.attemptTitle}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {copy.evidenceHint}
          </p>
        </div>
        <Button
          variant="outline"
          onClick={() => void query.refetch()}
          disabled={query.isFetching}
        >
          {copy.refresh}
        </Button>
      </div>
      {query.isError ? (
        <RequestError
          error={query.error}
          message={readFailure(query.error, copy.failed)}
          retry={() => void query.refetch()}
        />
      ) : null}
      {query.isPending ? (
        <LoadingSkeleton label={copy.loading} presentation="table" />
      ) : null}
      {view ? (
        <>
          <Link
            href={routes.workflow(view.attempt.workflowId)}
            className="underline"
          >
            {view.attempt.workflowTitle} ·{' '}
            {copy.ruleVersion(view.attempt.trackingVersion)}
          </Link>
          <dl className="grid grid-cols-[200px_minmax(0,1fr)] gap-x-6 gap-y-2 text-sm">
            <dt className="text-muted-foreground">{copy.outcome}</dt>
            <dd>
              {copy.status[view.attempt.state]}
              {view.attempt.diagnostic
                ? ` · ${copy.diagnostics[view.attempt.diagnostic]}`
                : ''}
            </dd>
            <dt className="text-muted-foreground">{copy.started}</dt>
            <dd>{performanceDate.format(new Date(view.attempt.startedAt))}</dd>
            <dt className="text-muted-foreground">{copy.observationEnds}</dt>
            <dd>
              {performanceDate.format(new Date(view.attempt.observationEndsAt))}
            </dd>
            <dt className="text-muted-foreground">{copy.correctionEnds}</dt>
            <dd>
              {performanceDate.format(new Date(view.attempt.correctionEndsAt))}
            </dd>
            <dt className="text-muted-foreground">{copy.fields.success}</dt>
            <dd>
              <code>{view.tracking.rules.success.eventName}</code>
            </dd>
            <dt className="text-muted-foreground">{copy.fields.environment}</dt>
            <dd>{copy.environments[view.attempt.environment]}</dd>
          </dl>
          <Freshness value={view.freshness} />
          <h2 className="text-lg font-medium">{copy.evidence}</h2>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{copy.occurred}</TableHead>
                <TableHead>
                  <span className="inline-flex items-center gap-1">
                    {copy.event}
                    <InfoTip label={aboutLabel(copy.event)}>
                      {tooltips.plugins.businessEvent}
                    </InfoTip>
                  </span>
                </TableHead>
                <TableHead>{copy.plugin}</TableHead>
                <TableHead>{copy.journey}</TableHead>
                <TableHead>{copy.duration}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {query.data?.pages
                .flatMap((page) => page.evidence.items)
                .map((event) => (
                  <TableRow key={event.eventId}>
                    <TableCell>
                      {performanceDate.format(new Date(event.occurredAt))}
                      <div className="text-xs text-muted-foreground">
                        {copy.received}:{' '}
                        {performanceDate.format(new Date(event.receivedAt))}
                      </div>
                    </TableCell>
                    <TableCell>
                      <code>{event.eventName ?? copy.noEventName}</code>
                      <div className="text-xs text-muted-foreground">
                        {event.included ? copy.included : copy.excluded}
                      </div>
                    </TableCell>
                    <TableCell>
                      {event.plugin ? (
                        <>
                          <Link
                            className="underline"
                            href={routes.plugin(event.plugin.id)}
                          >
                            {event.plugin.name}
                          </Link>
                          <div className="text-xs text-muted-foreground">
                            {event.plugin.deploymentRef} ·{' '}
                            {event.plugin.release?.label ?? copy.unknownPackage}
                          </div>
                        </>
                      ) : (
                        copy.noPlugin
                      )}
                    </TableCell>
                    <TableCell>
                      {event.journey ? (
                        <Link
                          className="underline"
                          href={routes.journey(event.journey.id)}
                        >
                          {copy.openJourney} ·{' '}
                          {copy.journeyStates[event.journey.state]}
                        </Link>
                      ) : (
                        copy.unlinked
                      )}
                    </TableCell>
                    <TableCell>
                      {event.durationMs === null
                        ? copy.noRate
                        : `${event.durationMs.toLocaleString()} ms`}
                    </TableCell>
                  </TableRow>
                ))}
            </TableBody>
          </Table>
          {query.hasNextPage ? (
            <Button
              variant="outline"
              className="self-start"
              disabled={query.isFetchingNextPage}
              onClick={() => void query.fetchNextPage()}
            >
              {query.isFetchingNextPage ? copy.loadingMore : copy.more}
            </Button>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
