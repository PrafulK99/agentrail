import type { SetupProgress } from '../../api/setup/progress';
import { routes } from '../../lib/routes';

/**
 * Where creating an organization goes: on to the tools step, or back to an
 * app's approval the person set out from, which setup interrupted.
 */
export function afterOrganizationCreated(pending: { connect: boolean }) {
  return pending.connect ? routes.resumeConnect : routes.onboarding;
}

export type OnboardingDestination =
  | { kind: 'create' }
  | { kind: 'tools' }
  | { kind: 'wait' }
  | { kind: 'unavailable' }
  | { kind: 'redirect'; to: string };

/**
 * Both steps share `/onboarding`. No selected organization, or an explicit
 * request to create another one, is the workspace form. A selected
 * organization with no onboarding row is the tools step. A row means that
 * organization has left the tools step: someone who can create another
 * organization gets the form, and everyone else goes Home.
 */
export function onboardingDestination(input: {
  organizationSelected: boolean;
  creatingNew: boolean;
  progressSettled: boolean;
  progress: SetupProgress | undefined;
  canCreate: boolean | undefined;
}): OnboardingDestination {
  if (!input.organizationSelected || input.creatingNew)
    return { kind: 'create' };
  if (!input.progressSettled) return { kind: 'wait' };
  if (input.progress === undefined) return { kind: 'unavailable' };
  if (input.progress === null) return { kind: 'tools' };
  if (input.canCreate === undefined) return { kind: 'wait' };
  if (input.canCreate) return { kind: 'redirect', to: routes.onboardingNew };
  return { kind: 'redirect', to: routes.productHome };
}
