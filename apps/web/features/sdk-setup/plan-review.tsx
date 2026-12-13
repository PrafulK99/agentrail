'use client';

import { useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { RefreshCw } from 'lucide-react';
import type {
  SdkSetupAttemptView,
  SdkSetupDiscoveryStatus,
  SdkSetupGithub,
  SdkSetupPlanRepositoryView,
  SdkSetupPlanView,
} from '@agentrail/contracts';
import { Alert, AlertDescription } from '@agentrail/ui/components/alert';
import { Badge } from '@agentrail/ui/components/badge';
import { Button } from '@agentrail/ui/components/button';
import { Separator } from '@agentrail/ui/components/separator';
import { StatusPill } from '@agentrail/ui/components/status-pill';
import { isLiveCloudAttempt } from '../../api/sdk-setup/attempt-state';
import {
  isSdkSetupWriteAccessMissing,
  useScanSdkSetupRepository,
  useStartSdkSetupAttempts,
} from '../../api/sdk-setup/mutations';
import { RequestError } from '../../components/feedback/request-error';
import { writeErrorMessage } from '../../lib/api-error-message';
import { Panel } from '../simulation-analytics/dashboard-chrome';
import {
  contractKindCopy,
  discoveryFailureCopy,
  discoveryStatusCopy,
  sdkSetupCopy,
} from './copy';
import { deployNoteSentences, orderStepSentences } from './plan-text';
import { LocalRunnerSheet } from './local-runner-sheet';
import {
  canStartRepository,
  hasQueuedLocalAttempt,
  RepositoryAttempt,
} from './repository-attempt';
import { ServiceRow } from './service-row';

const copy = sdkSetupCopy.review;

type Connected = Extract<SdkSetupGithub, { state: 'connected' }>;

const statusTone = {
  pending: 'neutral',
  running: 'neutral',
  discovered: 'success',
  failed: 'error',
} as const satisfies Record<SdkSetupDiscoveryStatus, string>;

// What each chosen repository holds and gets, then what holds across them:
// the contracts, the merge order and the deploy notes. The planner works
// these out on every read, so the page shows them as the API sends them.
export function PlanReview({
  plan,
  github,
}: {
  plan: SdkSetupPlanView;
  github: Connected;
}) {
  const start = useStartSdkSetupAttempts();
  const [batchStart, setBatchStart] = useState(false);
  const [localSheet, setLocalSheet] = useState<{
    repositoryId: string;
    attemptId: string;
    open: boolean;
  } | null>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  if (plan.repositories.length === 0) return null;

  const cloudAllowed = !github.paused && github.capabilities.openPullRequests;
  const { cloudAttemptsLeftToday: quota } = plan;
  const eligible = plan.repositories.filter(canStartRepository);
  const batch = eligible.filter(
    (repository) => repository.latestAttempt?.pullRequest?.state !== 'open',
  );
  const batchIds = batch.map((repository) => repository.id);
  const batchError = batchStart && start.isError;
  const writeAccessMissing = isSdkSetupWriteAccessMissing(start.error);
  const localRepository = plan.repositories.find(
    (repository) => repository.id === localSheet?.repositoryId,
  );

  function startCloud(planRepositoryIds: string[], batch: boolean) {
    setBatchStart(batch);
    start.mutate({ planRepositoryIds, mode: 'cloud' });
  }

  function runLocally(
    repository: SdkSetupPlanRepositoryView,
    event: MouseEvent<HTMLButtonElement>,
  ) {
    const trigger = event.currentTarget;
    const section = trigger.closest<HTMLElement>('section[aria-label]');
    const showSheet = (attempt: SdkSetupAttemptView | null | undefined) => {
      if (!hasQueuedLocalAttempt(attempt)) return;
      returnFocus.current = trigger.isConnected ? trigger : section;
      setLocalSheet({
        repositoryId: repository.id,
        attemptId: attempt.id,
        open: true,
      });
    };

    if (hasQueuedLocalAttempt(repository.latestAttempt)) {
      showSheet(repository.latestAttempt);
      return;
    }

    setBatchStart(false);
    start.mutate(
      { planRepositoryIds: [repository.id], mode: 'local' },
      {
        onSuccess: (updated) =>
          showSheet(
            updated.repositories.find((row) => row.id === repository.id)
              ?.latestAttempt,
          ),
      },
    );
  }

  function localAction(
    repository: SdkSetupPlanRepositoryView,
    batchRecovery = false,
  ) {
    if (
      github.paused ||
      (!canStartRepository(repository) &&
        !hasQueuedLocalAttempt(repository.latestAttempt))
    )
      return null;

    const label = hasQueuedLocalAttempt(repository.latestAttempt)
      ? 'View local command'
      : 'Run locally';
    return (
      <Button
        key={repository.id}
        type="button"
        size="sm"
        variant="secondary"
        className="self-start"
        disabled={start.isPending}
        onClick={(event) => runLocally(repository, event)}
      >
        {label}
        {batchRecovery ? ` · ${repository.fullName}` : null}
      </Button>
    );
  }

  const deployNotes = deployNoteSentences(plan);
  return (
    <Panel title={copy.title} description={copy.description}>
      {cloudAllowed ? (
        <CloudStart
          quota={quota}
          batchCount={batchIds.length}
          pending={start.isPending}
          onStart={() => startCloud(batchIds, true)}
        />
      ) : null}
      {batchError ? (
        <div className="flex flex-col gap-2">
          <RequestError
            error={start.error}
            message={writeErrorMessage(start.error)}
          />
          {writeAccessMissing ? (
            <>
              <ApproveWriteAccess settingsUrl={github.settingsUrl} />
              <div className="flex flex-wrap gap-2">
                {eligible
                  .filter((repository) =>
                    start.variables.planRepositoryIds.includes(repository.id),
                  )
                  .map((repository) => localAction(repository, true))}
              </div>
            </>
          ) : null}
        </div>
      ) : null}
      {plan.repositories.map((repository, index) => {
        const rowError =
          start.isError &&
          !batchStart &&
          start.variables.planRepositoryIds.includes(repository.id)
            ? start.error
            : null;

        return (
          <div key={repository.id} className="flex flex-col gap-3">
            {index > 0 ? <Separator /> : null}
            <RepositorySection
              plan={plan}
              repository={repository}
              scanAllowed={!github.paused && github.capabilities.readCode}
              actions={
                <RepositoryRuns
                  attempt={repository.latestAttempt}
                  error={rowError}
                  settingsUrl={github.settingsUrl}
                  localAction={localAction(repository)}
                  cloudAllowed={
                    cloudAllowed && quota > 0 && canStartRepository(repository)
                  }
                  pending={start.isPending}
                  onStartCloud={() => startCloud([repository.id], false)}
                />
              }
            />
          </div>
        );
      })}
      {localRepository && localSheet ? (
        <LocalRunnerSheet
          planId={plan.id}
          repository={localRepository}
          open={
            localSheet.open &&
            localSheet.attemptId === localRepository.latestAttempt?.id &&
            !github.paused
          }
          onClose={() =>
            setLocalSheet({
              ...localSheet,
              open: false,
            })
          }
          onCloseAutoFocus={(event) => {
            if (returnFocus.current?.isConnected) {
              event.preventDefault();
              returnFocus.current.focus();
            }
          }}
        />
      ) : null}
      <Separator />
      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold">{copy.contracts}</h3>
        {plan.contracts.length === 0 ? (
          <p className="text-sm text-muted-foreground">{copy.noContracts}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {plan.contracts.map((contract) => (
              <li
                key={`${contract.kind}:${contract.serviceIds.join(':')}`}
                className="flex items-start gap-2 text-sm"
              >
                <Badge variant="label">{contractKindCopy[contract.kind]}</Badge>
                <span>{contract.sentence}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <MergeOrder plan={plan} />
      {deployNotes.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">{copy.deployNotes}</h3>
          <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
            {deployNotes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </section>
      ) : null}
      {plan.warnings.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">{copy.warnings}</h3>
          <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
            {plan.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </section>
      ) : null}
    </Panel>
  );
}

function CloudStart({
  quota,
  batchCount,
  pending,
  onStart,
}: {
  quota: number;
  batchCount: number;
  pending: boolean;
  onStart: () => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-muted-foreground">
        {quota.toLocaleString()} Cloud {quota === 1 ? 'run' : 'runs'} left
        today. The limit resets at 00:00 UTC.
      </p>
      <p className="text-sm text-muted-foreground">
        Only repositories you start in Cloud are cloned and read by an AI model.
        A person must merge every pull request.
      </p>
      {batchCount > 0 ? (
        <Button
          type="button"
          size="sm"
          className="self-start"
          disabled={pending || batchCount > quota}
          onClick={onStart}
        >
          Open pull requests
        </Button>
      ) : null}
      {batchCount > quota && quota > 0 ? (
        <p className="text-sm text-muted-foreground">
          Start repositories individually to stay within today’s Cloud limit.
        </p>
      ) : null}
    </div>
  );
}

function RepositoryRuns({
  attempt,
  error,
  settingsUrl,
  localAction,
  cloudAllowed,
  pending,
  onStartCloud,
}: {
  attempt: SdkSetupAttemptView | null;
  error: Error | null;
  settingsUrl: string;
  localAction: ReactNode;
  cloudAllowed: boolean;
  pending: boolean;
  onStartCloud: () => void;
}) {
  const recoverWrite = isSdkSetupWriteAccessMissing(error);
  const recoverAttempt =
    attempt?.status === 'failed' && attempt.failure === 'write_access_missing';
  const localInAlert = recoverAttempt && !recoverWrite;
  return (
    <>
      {attempt ? (
        <RepositoryAttempt
          attempt={attempt}
          recovery={localInAlert ? localAction : null}
        />
      ) : null}
      {error ? (
        <div className="flex flex-col gap-2">
          <RequestError error={error} message={writeErrorMessage(error)} />
          {recoverWrite ? (
            <ApproveWriteAccess settingsUrl={settingsUrl} />
          ) : null}
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2 empty:hidden">
        {cloudAllowed ? (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={pending}
            onClick={onStartCloud}
          >
            {attempt ? 'Run again' : 'Open pull request'}
          </Button>
        ) : null}
        {localInAlert ? null : localAction}
      </div>
    </>
  );
}

function ApproveWriteAccess({ settingsUrl }: { settingsUrl: string }) {
  return (
    <a
      href={settingsUrl}
      target="_blank"
      rel="noreferrer"
      className="self-start text-sm font-semibold underline"
    >
      {sdkSetupCopy.github.approve}
    </a>
  );
}

function MergeOrder({ plan }: { plan: SdkSetupPlanView }) {
  const { mergeOrder } = plan;
  if (mergeOrder.kind === 'ordered' && mergeOrder.repositories.length < 2)
    return null;
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">{copy.mergeOrder}</h3>
      {mergeOrder.kind === 'ordered' ? (
        <ol className="flex list-decimal flex-col gap-1 pl-5 text-sm">
          {mergeOrder.repositories.map((repository) => (
            <li key={repository}>{repository}</li>
          ))}
        </ol>
      ) : (
        <>
          <p className="text-sm">{copy.cycle}</p>
          <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
            {orderStepSentences(plan).map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function RepositorySection({
  plan,
  repository,
  scanAllowed,
  actions,
}: {
  plan: SdkSetupPlanView;
  repository: SdkSetupPlanRepositoryView;
  scanAllowed: boolean;
  actions: ReactNode;
}) {
  const scan = useScanSdkSetupRepository();
  const { discovery, latestAttempt } = repository;
  const scanning =
    discovery.status === 'pending' || discovery.status === 'running';
  return (
    <section
      aria-label={repository.fullName}
      tabIndex={-1}
      className="flex flex-col gap-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="truncate text-sm font-semibold">
            {repository.fullName}
          </h3>
          <StatusPill tone={statusTone[discovery.status]}>
            {discoveryStatusCopy[discovery.status]}
          </StatusPill>
        </div>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          aria-label={copy.scanRepository(repository.fullName)}
          disabled={
            !scanAllowed ||
            scanning ||
            scan.isPending ||
            isLiveCloudAttempt(latestAttempt)
          }
          onClick={() =>
            scan.mutate({ planId: plan.id, repositoryId: repository.id })
          }
        >
          <RefreshCw aria-hidden="true" />
          {scan.isPending ? copy.scanning : copy.scan}
        </Button>
      </div>
      {discovery.status === 'failed' && discovery.failure ? (
        <Alert variant="error" role="status">
          <AlertDescription>
            {discoveryFailureCopy[discovery.failure]}
          </AlertDescription>
        </Alert>
      ) : null}
      {scan.isError ? (
        <RequestError
          error={scan.error}
          message={writeErrorMessage(scan.error)}
        />
      ) : null}
      {repository.unsupportedManifests.length > 0 ? (
        <p className="text-sm text-muted-foreground">
          {copy.notCovered(repository.unsupportedManifests)}
        </p>
      ) : null}
      {repository.services.length === 0 ? (
        discovery.status === 'discovered' ? (
          <p className="text-sm text-muted-foreground">{copy.noServices}</p>
        ) : null
      ) : (
        <ul className="flex flex-col gap-3">
          {repository.services.map((service) => (
            <li key={service.id}>
              <ServiceRow
                plan={plan}
                service={service}
                attempt={latestAttempt}
              />
            </li>
          ))}
        </ul>
      )}
      {actions}
    </section>
  );
}
