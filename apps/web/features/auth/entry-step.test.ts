import type { IdentityBootstrapResponse } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';
import { routes } from '../../lib/routes';
import { entryStep } from './entry-step';

const identity: IdentityBootstrapResponse = {
  userId: '11111111-1111-4111-8111-111111111111',
  email: 'person@example.com',
  canCreateOrganization: true,
  inviteCodeRequired: false,
  inviteCodesEnabled: false,
  pendingInvitationCount: 0,
};
const team = {
  orgId: '22222222-2222-4222-8222-222222222222',
  workspaceId: '33333333-3333-4333-8333-333333333333',
};

describe('where a signed-in person goes next', () => {
  // Fails if someone sends a person who still needs a code straight to
  // creating an organization, or makes someone invited to a team enter one.
  it.each([
    [
      'enters a code before creating an organization',
      { ...identity, canCreateOrganization: false, inviteCodeRequired: true },
      { kind: 'navigate', to: routes.access },
    ],
    [
      'creates an organization when no code is asked for',
      identity,
      { kind: 'navigate', to: routes.onboarding },
    ],
    [
      'joins their team without a code',
      {
        ...identity,
        canCreateOrganization: false,
        inviteCodeRequired: true,
        defaultSwitchCandidate: team,
      },
      { kind: 'switch', orgId: team.orgId },
    ],
  ] as const)('%s', (_, bootstrap, step) => {
    expect(entryStep(bootstrap, { connect: false })).toEqual(step);
  });

  // Fails if someone stops sending a person back to the app's approval they
  // set out from, or sends someone with no organization there before setup.
  it.each([
    [
      'goes back to the approval once they belong to an organization',
      { ...identity, defaultSwitchCandidate: team },
      { kind: 'navigate', to: routes.resumeConnect },
    ],
    [
      'sets up an organization first when they have none',
      identity,
      { kind: 'navigate', to: routes.onboarding },
    ],
    [
      'enters a code first when creating one asks for it',
      { ...identity, canCreateOrganization: false, inviteCodeRequired: true },
      { kind: 'navigate', to: routes.access },
    ],
  ] as const)('with an app waiting for approval, %s', (_, bootstrap, step) => {
    expect(entryStep(bootstrap, { connect: true })).toEqual(step);
  });
});
