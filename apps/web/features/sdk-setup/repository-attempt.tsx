import type { ComponentProps, ReactNode } from 'react';
import type {
  SdkSetupAttemptStatus,
  SdkSetupAttemptView,
  SdkSetupPlanRepositoryView,
  SdkSetupPrState,
  SdkSetupServiceView,
} from '@agentrail/contracts';
import { ExternalLink } from 'lucide-react';
import { Alert, AlertDescription } from '@agentrail/ui/components/alert';
import { StatusPill } from '@agentrail/ui/components/status-pill';
import { isLiveCloudAttempt } from '../../api/sdk-setup/attempt-state';

type Tone = ComponentProps<typeof StatusPill>['tone'];
type Status = readonly [label: string, tone: Tone];

const attemptStatus = {
  queued: ['Waiting for a runner', 'neutral'],
  running: ['Running', 'neutral'],
  publishing: ['Opening pull request', 'neutral'],
  pr_opened: ['Pull request opened', 'success'],
  pr_updated: ['Pull request updated', 'success'],
  no_changes: ['No changes needed', 'success'],
  reported: ['Reported', 'success'],
  failed: ['Failed', 'error'],
  superseded: ['Superseded', 'neutral'],
} as const satisfies Record<SdkSetupAttemptStatus, Status>;

const pullRequestStatus = {
  open: ['Open', 'neutral'],
  merged: ['Merged', 'success'],
  closed: ['Closed', 'neutral'],
} as const satisfies Record<SdkSetupPrState, Status>;

export function canStartRepository(repository: SdkSetupPlanRepositoryView) {
  const { discovery, latestAttempt, services } = repository;
  return (
    discovery.status === 'discovered' &&
    latestAttempt?.pullRequest?.state !== 'merged' &&
    !isLiveCloudAttempt(latestAttempt) &&
    services.some(
      (service) => service.selected && service.planned?.guideUrl === null,
    )
  );
}

export function hasQueuedLocalAttempt(
  attempt: SdkSetupAttemptView | null | undefined,
): attempt is SdkSetupAttemptView & { mode: 'local'; status: 'queued' } {
  return attempt?.mode === 'local' && attempt.status === 'queued';
}

export function RepositoryAttempt({
  attempt,
  recovery,
}: {
  attempt: SdkSetupAttemptView;
  recovery?: ReactNode;
}) {
  const { pullRequest } = attempt;
  const [label, tone] = hasQueuedLocalAttempt(attempt)
    ? (['Waiting for local run', 'neutral'] as const)
    : attemptStatus[attempt.status];
  const prStatus = pullRequest && pullRequestStatus[pullRequest.state];
  return (
    <>
      <div
        aria-live="polite"
        className="flex flex-wrap items-center gap-2 text-sm"
      >
        <span>
          Attempt #{attempt.attemptNumber} ·{' '}
          {attempt.mode === 'cloud' ? 'Cloud' : 'Local'}
        </span>
        <StatusPill tone={tone}>{label}</StatusPill>
        {pullRequest && prStatus ? (
          <>
            <a
              href={pullRequest.url}
              target="_blank"
              rel="noreferrer"
              aria-label={`Pull request #${pullRequest.number}`}
              className="inline-flex items-center gap-1 font-semibold underline"
            >
              #{pullRequest.number}
              <ExternalLink aria-hidden="true" className="size-3" />
            </a>
            <StatusPill tone={prStatus[1]}>{prStatus[0]}</StatusPill>
          </>
        ) : null}
      </div>
      {attempt.status === 'failed' ? (
        <Alert variant="error">
          <AlertDescription>
            <p>
              {attempt.failureSentence ??
                'Setup failed. Try running this repository again.'}
            </p>
            {recovery}
          </AlertDescription>
        </Alert>
      ) : null}
      {pullRequest?.state === 'merged' ? (
        <p className="text-sm text-muted-foreground">
          This pull request was merged. Setup cannot run again for this
          repository.
        </p>
      ) : null}
    </>
  );
}

const readyStatus = ['Ready', 'neutral'] as const;
const serviceAttemptStatus = {
  ...attemptStatus,
  queued: ['Waiting', 'neutral'],
  pr_opened: readyStatus,
  pr_updated: readyStatus,
  reported: readyStatus,
  superseded: readyStatus,
} as const satisfies Record<SdkSetupAttemptStatus, Status>;

function serviceStatus(
  service: SdkSetupServiceView,
  attempt: SdkSetupAttemptView | null,
): Status {
  if (!service.selected) return ['Not selected', 'neutral'];
  if (service.planned?.guideUrl) return ['Install guide', 'neutral'];
  if (attempt?.pullRequest?.state === 'merged') return pullRequestStatus.merged;
  if (attempt?.pullRequest) return ['In pull request', 'neutral'];

  return attempt ? serviceAttemptStatus[attempt.status] : readyStatus;
}

export function ServiceStatus({
  service,
  attempt,
}: {
  service: SdkSetupServiceView;
  attempt: SdkSetupAttemptView | null;
}) {
  const [label, tone] = serviceStatus(service, attempt);
  return <StatusPill tone={tone}>{label}</StatusPill>;
}
