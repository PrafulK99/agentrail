'use client';
import { useMemo, useState } from 'react';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { useLocationSearch } from '../../lib/url-state';
import type { WorkflowDetail } from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { LoadingSkeleton } from '@agentrail/ui/components/loading-skeleton';
import {
  useTracking,
  useNamespaces,
  useWorkflowPerformance,
} from '../../api/plugin-performance/queries';
import { useSaveTracking } from '../../api/plugin-performance/mutations';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure, writeErrorMessage } from '../../lib/api-error-message';
import { useOrganization } from '../../lib/organization-context';
import { useReplaceSearchParams } from '../../lib/url-state';
import { TrackingForm } from './tracking-form';
import { AuthorizeProducers } from './authorize-producers';
import { NamespaceForm } from './namespace-form';
import { PerformanceChoice } from './choice';
import { EnvironmentChoice, usePerformanceEnvironment } from './environment';
import { AttemptTable, Freshness } from './attempts';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { aboutLabel, tooltips } from '../../copy/tooltips';
import { performanceCopy as copy, performanceDate } from './copy';
export function TrackingSection({ workflow }: { workflow: WorkflowDetail }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="flex flex-col gap-4 border-t pt-4">
      <div>
        <h3 className="flex items-center gap-1 font-medium">
          {copy.title}
          <InfoTip label={aboutLabel(copy.title)}>
            {tooltips.plugins.productionTracking}
          </InfoTip>
        </h3>
        <p className="text-sm text-muted-foreground">{copy.separate}</p>
      </div>
      <Button
        className="self-start"
        variant="outline"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {open ? copy.hide : copy.show}
      </Button>
      {open ? <TrackingPanel workflow={workflow} /> : null}
    </section>
  );
}
function TrackingPanel({ workflow }: { workflow: WorkflowDetail }) {
  const { role } = useOrganization();
  const query = useTracking(workflow.id);
  const [configure, setConfigure] = useState(false);
  return (
    <div className="flex flex-col gap-4">
      {query.isError ? (
        <RequestError
          error={query.error}
          message={readFailure(query.error, copy.failed)}
          retry={() => void query.refetch()}
        />
      ) : null}
      {query.isPending ? (
        <LoadingSkeleton label={copy.loading} presentation="summary" />
      ) : null}
      {query.data ? (
        <>
          <WorkflowPerformanceView
            workflowId={workflow.id}
            versions={query.data.versions}
          />
          {role === 'admin' ? (
            <>
              <Button
                variant="outline"
                className="self-start"
                aria-expanded={configure}
                onClick={() => setConfigure((value) => !value)}
              >
                {copy.configure}
              </Button>
              {configure ? (
                <TrackingEditor workflow={workflow} tracking={query.data} />
              ) : null}
            </>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
function TrackingEditor({
  workflow,
  tracking,
}: {
  workflow: WorkflowDetail;
  tracking: NonNullable<ReturnType<typeof useTracking>['data']>;
}) {
  const namespaces = useNamespaces();
  const save = useSaveTracking(workflow.id);
  const [create, setCreate] = useState(false);
  const [authorize, setAuthorize] = useState(false);
  const definitions = useMemo(
    () =>
      workflow.versions.map((version) => ({
        id: version.id,
        version: version.version,
        steps: version.content.steps,
      })),
    [workflow.versions],
  );
  const namespaceItems = useMemo(
    () => namespaces.data?.pages.flatMap((page) => page.items) ?? [],
    [namespaces.data?.pages],
  );
  return (
    <div className="flex flex-col gap-4">
      {namespaces.isError ? (
        <RequestError
          error={namespaces.error}
          message={readFailure(namespaces.error, copy.failed)}
          retry={() => void namespaces.refetch()}
        />
      ) : null}
      {namespaces.isPending ? (
        <LoadingSkeleton label={copy.loading} presentation="form" />
      ) : null}
      {namespaces.data ? (
        <>
          {workflow.versions.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {copy.noDefinitions}
            </p>
          ) : null}
          <TrackingForm
            tracking={tracking}
            definitions={definitions}
            namespaces={namespaceItems}
            pending={save.isPending}
            onSave={(input, saved) => save.mutate(input, { onSuccess: saved })}
          />
          {tracking.current ? (
            <p className="text-sm">
              {copy.namespaceId}: <code>{tracking.current.namespaceId}</code>
            </p>
          ) : null}
          {save.error ? (
            <p className="text-sm text-destructive" role="alert">
              {writeErrorMessage(save.error)}
            </p>
          ) : null}
          {save.isSuccess ? (
            <p role="status" className="text-sm">
              {copy.saved}
            </p>
          ) : null}
          {namespaces.hasNextPage ? (
            <Button
              variant="outline"
              disabled={namespaces.isFetchingNextPage}
              onClick={() => void namespaces.fetchNextPage()}
            >
              {copy.more}
            </Button>
          ) : null}
        </>
      ) : null}
      <Button
        variant="outline"
        className="self-start"
        aria-expanded={create}
        onClick={() => setCreate((value) => !value)}
      >
        {copy.createNamespace}
      </Button>
      {create ? <NamespaceForm /> : null}
      {tracking.current ? (
        <>
          <Button
            className="self-start"
            variant="outline"
            aria-expanded={authorize}
            onClick={() => setAuthorize((value) => !value)}
          >
            {copy.authorizeProducers}
          </Button>
          {authorize ? (
            <AuthorizeProducers namespaceId={tracking.current.namespaceId} />
          ) : null}
        </>
      ) : null}
    </div>
  );
}
function WorkflowPerformanceView({
  workflowId,
  versions,
}: {
  workflowId: string;
  versions: NonNullable<ReturnType<typeof useTracking>['data']>['versions'];
}) {
  const { environment, change } = usePerformanceEnvironment();
  const params = useLocationSearch();
  const replace = useReplaceSearchParams();
  const version = versions.find(
    (item) => item.id === params.get('trackingRules'),
  );
  const query = useWorkflowPerformance(workflowId, {
    environment,
    ...(version ? { trackingVersionId: version.id } : {}),
  });
  const view = query.data?.pages[0];
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-end gap-4">
        <EnvironmentChoice value={environment} onChange={change} />
        <PerformanceChoice
          label={copy.current}
          value={version?.id ?? 'current'}
          choices={[
            { value: 'current', label: copy.current },
            ...versions.map((item) => ({
              value: item.id,
              label: copy.ruleVersion(item.version),
            })),
          ]}
          onChange={(value) =>
            replace({ trackingRules: value === 'current' ? undefined : value })
          }
        />
        <Button
          variant="outline"
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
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
      {query.isPending ? <PerformanceSkeleton /> : null}
      {view ? (
        <>
          <p className="text-sm text-muted-foreground">
            {copy.range(
              performanceDate.format(new Date(view.window.from)),
              performanceDate.format(new Date(view.window.to)),
            )}
          </p>
          <Freshness value={view.freshness} />
          {view.status === 'not_configured' ? (
            <p>{copy.noConfiguration}</p>
          ) : (
            <>
              <div className="rounded-lg border p-4">
                <h4 className="text-sm text-muted-foreground">{copy.rate}</h4>
                <p className="my-2 text-2xl font-semibold">
                  {view.completionRate === null
                    ? copy.noRate
                    : new Intl.NumberFormat(undefined, {
                        style: 'percent',
                        maximumFractionDigits: 1,
                      }).format(view.completionRate)}
                </p>
                <p className="text-sm text-muted-foreground">
                  {copy.rateHint} {copy.immature}
                </p>
                <dl className="mt-4 grid grid-cols-3 gap-3">
                  {(
                    [
                      'starts',
                      'mature',
                      'pending',
                      'completedEventually',
                      'unknown',
                      'failed',
                    ] as const
                  ).map((key) => (
                    <div key={key}>
                      <dt className="flex items-center gap-1 text-xs text-muted-foreground">
                        {copy.counts[key]}
                        {key === 'completedEventually' ? (
                          <InfoTip label={aboutLabel(copy.counts[key])}>
                            {tooltips.plugins.completedEventually}
                          </InfoTip>
                        ) : null}
                      </dt>
                      <dd>{view.counts[key].toLocaleString()}</dd>
                    </div>
                  ))}
                </dl>
              </div>
              <AttemptTable
                items={
                  query.data?.pages.flatMap((page) => page.attempts.items) ?? []
                }
              />
            </>
          )}
          {query.hasNextPage ? (
            <Button
              variant="outline"
              className="self-start"
              disabled={query.isFetchingNextPage}
              onClick={() => void query.fetchNextPage()}
            >
              {copy.more}
            </Button>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

function PerformanceSkeleton() {
  return (
    <div className="rounded-lg border p-4" role="status">
      <span className="sr-only">{copy.loading}</span>
      <Skeleton className="h-4 w-24" aria-hidden="true" />
      <Skeleton className="my-2 h-8 w-16" aria-hidden="true" />
      <Skeleton className="h-4 w-48" aria-hidden="true" />
      <div className="mt-4 grid grid-cols-3 gap-3" aria-hidden="true">
        {['starts', 'mature', 'pending', 'completed', 'unknown', 'failed'].map(
          (key) => (
            <div key={key} className="flex flex-col gap-1">
              <Skeleton className="h-3 w-16" />
              <Skeleton className="h-5 w-10" />
            </div>
          ),
        )}
      </div>
    </div>
  );
}
