import { LocalAuthError } from '@agentrail/web-auth/local-api';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '../../api/errors';
import { errorMessage } from '../api-error-message';
import { switchOrganization } from './organization-actions';

const mocks = vi.hoisted(() => ({
  withAuth: vi.fn(),
  refreshSession: vi.fn(),
  prepareOrganizationSwitch: vi.fn(),
}));

// The real module imports Next's server runtime, which a test cannot load.
vi.mock('@edition/auth-adapter', () => ({
  withSession: mocks.withAuth,
  webAuth: () => ({ refreshSession: mocks.refreshSession }),
}));
vi.mock('../../api/server', () => ({ serverApiRequest: vi.fn() }));
vi.mock('../../api/context/requests', () => ({
  prepareOrganizationSwitch: mocks.prepareOrganizationSwitch,
  validateOrganizationSwitch: vi.fn(),
}));

const TARGET_ORG_ID = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';

describe('switchOrganization', () => {
  beforeEach(() => {
    mocks.withAuth.mockResolvedValue({
      user: { id: 'user_1' },
      accessToken: 'access-token',
      organizationId: 'org_current',
    });
    mocks.prepareOrganizationSwitch.mockResolvedValue({
      orgId: TARGET_ORG_ID,
      externalAuthOrgId: 'org_target',
      workspaceId: '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c',
    });
  });

  // A refusal the switch expects is shown to the person switching; anything
  // else is a defect, and turning it into a message would hide it from the
  // server's logs.
  it.each([
    {
      kind: 'the API refusing the switch',
      failing: 'prepare',
      error: new ApiError(
        403,
        'ORGANIZATION_ACCESS_DENIED',
        'You no longer have access to this organization.',
      ),
      outcome: 'message',
    },
    {
      kind: 'local auth refusing to renew the session',
      failing: 'refresh',
      error: new LocalAuthError(403),
      outcome: 'message',
    },
    {
      kind: 'a defect',
      failing: 'prepare',
      error: new TypeError('a bug in preparing the switch'),
      outcome: 'throws',
    },
  ])('given $kind, $outcome', async ({ failing, error, outcome }) => {
    if (failing === 'prepare')
      mocks.prepareOrganizationSwitch.mockRejectedValue(error);
    else mocks.refreshSession.mockRejectedValue(error);
    const switched = switchOrganization(TARGET_ORG_ID);
    if (outcome === 'throws') await expect(switched).rejects.toBe(error);
    else
      await expect(switched).resolves.toEqual({
        ok: false,
        message: errorMessage(error),
      });
  });
});
