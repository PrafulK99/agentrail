import type { OnboardingResponse, OnboardingStep } from '@agentrail/contracts';

// Setup is the web name for the onboarding flow. `null` is a workspace whose
// flow has not started, which the API answers with 404.
export type SetupProgress = OnboardingResponse | null;

export function isAutomaticStep(step: OnboardingStep) {
  return step === 'researching' || step === 'generating';
}

// A running stage is the only state that changes without anyone acting, so it
// is the only one worth polling. A failed stage waits for a retry.
export function isSetupRunning(progress: SetupProgress | undefined) {
  return Boolean(
    progress && isAutomaticStep(progress.step) && !progress.failed,
  );
}
