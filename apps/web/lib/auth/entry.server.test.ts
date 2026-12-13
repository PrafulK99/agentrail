import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '../../api/errors';
import { routes } from '../routes';
import { entryDestination } from './entry.server';

const mocks = vi.hoisted(() => ({
  getIdentity: vi.fn(),
  getCurrentContext: vi.fn(),
}));

// `server-only` throws outside a server build; the requests are mocked so
// each test sets the API's answers.
vi.mock('server-only', () => ({}));
vi.mock('../../api/context/requests', () => ({
  getIdentity: mocks.getIdentity,
  getCurrentContext: mocks.getCurrentContext,
}));

const DEFAULT_ORG_ID = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
const OTHER_ORG_ID = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5d';

const identity = {
  userId: '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a50',
  email: 'member@mailer.test',
  canCreateOrganization: true,
  inviteCodeRequired: false,
  inviteCodesEnabled: false,
  pendingInvitationCount: 0,
  defaultSwitchCandidate: {
    orgId: DEFAULT_ORG_ID,
    workspaceId: '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c',
  },
};
// Someone new: in no organization yet, so the next step is onboarding.
const newcomer = { ...identity, defaultSwitchCandidate: undefined };
const inOrganization = (id: string) => ({ organization: { id } });
const contextRefused = new ApiError(
  403,
  'ORGANIZATION_CONTEXT_INVALID',
  'You no longer have access to this organization.',
);

describe('entryDestination', () => {
  beforeEach(() => {
    mocks.getIdentity.mockResolvedValue(identity);
  });

  // Only a session already in the organization the API chose skips the
  // browser step; any other session must be moved, or the person would work
  // in an organization the entry rules did not pick. A next step that is a
  // page is decided before the current organization is looked at.
  it.each([
    {
      kind: 'of someone new',
      person: newcomer,
      current: () => Promise.reject(contextRefused),
      destination: routes.onboarding,
    },
    {
      kind: 'already in the default organization',
      person: identity,
      current: () => Promise.resolve(inOrganization(DEFAULT_ORG_ID)),
      destination: routes.productHome,
    },
    {
      kind: 'in another organization',
      person: identity,
      current: () => Promise.resolve(inOrganization(OTHER_ORG_ID)),
      destination: null,
    },
    {
      kind: 'in no organization',
      person: identity,
      current: () => Promise.reject(contextRefused),
      destination: null,
    },
  ])(
    'a session $kind goes to $destination',
    async ({ person, current, destination }) => {
      mocks.getIdentity.mockResolvedValue(person);
      mocks.getCurrentContext.mockImplementation(current);
      await expect(entryDestination('access-token', false)).resolves.toBe(
        destination,
      );
    },
  );

  it('leaves an identity the API refused to the browser step, which shows why', async () => {
    mocks.getIdentity.mockRejectedValue(
      new ApiError(503, 'API_UNAVAILABLE', 'Agentrail is unavailable.'),
    );
    mocks.getCurrentContext.mockRejectedValue(contextRefused);
    await expect(entryDestination('access-token', false)).resolves.toBeNull();
  });

  it('throws a defect instead of hiding it behind the browser step', async () => {
    const defect = new TypeError('a bug in reading the identity');
    mocks.getIdentity.mockRejectedValue(defect);
    mocks.getCurrentContext.mockResolvedValue(inOrganization(DEFAULT_ORG_ID));
    await expect(entryDestination('access-token', false)).rejects.toBe(defect);
  });
});
