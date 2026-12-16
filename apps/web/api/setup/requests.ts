import {
  onboardingAdvanceRequestSchema,
  onboardingResponseSchema,
  type OnboardingStep,
} from '@agentrail/contracts';
import type { Api } from '../client';
import { ApiError } from '../errors';
import type { SetupProgress } from './progress';

function setupPath(workspaceId: string) {
  return `/v1/workspaces/${encodeURIComponent(workspaceId)}/onboarding`;
}

// A flow that has not started has nothing to read, and the API says so with
// 404. That absence is a state of the flow, so it is returned rather than
// thrown.
export async function getSetupProgress(
  api: Api,
  workspaceId: string,
  signal: AbortSignal,
): Promise<SetupProgress> {
  try {
    return await api(setupPath(workspaceId), onboardingResponseSchema, {
      signal,
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

// Closes the ready-to-review notice for everyone in the workspace. A close
// that finds it already closed is answered with the current state.
export const dismissReadyNotice = (api: Api, workspaceId: string) =>
  api(
    `${setupPath(workspaceId)}/ready-notice/dismiss`,
    onboardingResponseSchema,
    { method: 'POST' },
  );

// The server chooses the first step from the available providers. A retry
// names the failed step so a stale click cannot advance a different one.
export const advanceSetup = (
  api: Api,
  workspaceId: string,
  step?: OnboardingStep,
) =>
  api(`${setupPath(workspaceId)}/advance`, onboardingResponseSchema, {
    method: 'POST',
    body: onboardingAdvanceRequestSchema.parse({ step }),
  });
