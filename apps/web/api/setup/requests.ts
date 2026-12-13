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

// Carries the step the screen is showing, so a repeated click or a second
// Admin acting at the same time is answered with the current state rather than
// advancing twice. Starting sends `researching`: with no flow yet the API
// ignores it and starts one, and a stale "not started" screen is answered with
// the current step instead of continuing someone else's review.
export const advanceSetup = (
  api: Api,
  workspaceId: string,
  step: OnboardingStep,
) =>
  api(`${setupPath(workspaceId)}/advance`, onboardingResponseSchema, {
    method: 'POST',
    body: onboardingAdvanceRequestSchema.parse({ step }),
  });
