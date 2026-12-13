import type { IdentityBootstrapResponse } from '@agentrail/contracts';
import { routes } from '../../lib/routes';

/**
 * Where a signed-in person goes next: into an organization they belong to,
 * to enter an invite code while creating one asks for it, or to create one.
 * Belonging to an organization comes first, so someone invited to a team
 * never needs a code to reach it. Someone who set out from an app's approval
 * goes back to it once they belong to an organization; without one, they set
 * one up first, and creating it brings them back.
 */
export function entryStep(
  identity: IdentityBootstrapResponse,
  pending: { connect: boolean },
): { kind: 'switch'; orgId: string } | { kind: 'navigate'; to: string } {
  if (identity.defaultSwitchCandidate && pending.connect)
    return { kind: 'navigate', to: routes.resumeConnect };
  if (identity.defaultSwitchCandidate)
    return { kind: 'switch', orgId: identity.defaultSwitchCandidate.orgId };
  return {
    kind: 'navigate',
    to: identity.inviteCodeRequired ? routes.access : routes.onboarding,
  };
}
