import type { SdkSetupAttemptView } from '@agentrail/contracts';

export function isLiveAttempt(attempt: SdkSetupAttemptView | null) {
  return (
    attempt?.status === 'queued' ||
    attempt?.status === 'running' ||
    attempt?.status === 'publishing'
  );
}

export function isLiveCloudAttempt(attempt: SdkSetupAttemptView | null) {
  return attempt?.mode === 'cloud' && isLiveAttempt(attempt);
}
