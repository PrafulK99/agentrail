import type {
  IdentityDirectory,
  IdentityMirror,
} from '../../src/ports/external-auth.js';

type ExternalAuthStub = IdentityDirectory & IdentityMirror;

function unsupported(operation: keyof ExternalAuthStub): Error {
  return new Error(`Unexpected external-auth operation: ${operation}`);
}

export function createExternalAuthStub(
  overrides: Partial<ExternalAuthStub> = {},
): ExternalAuthStub {
  return {
    getUser: () => Promise.reject(unsupported('getUser')),
    getOrganizationByExternalId: () =>
      Promise.reject(unsupported('getOrganizationByExternalId')),
    createOrganization: () => Promise.reject(unsupported('createOrganization')),
    updateOrganization: () => Promise.reject(unsupported('updateOrganization')),
    listMemberships: () => Promise.reject(unsupported('listMemberships')),
    createMembership: () => Promise.reject(unsupported('createMembership')),
    updateMembership: () => Promise.reject(unsupported('updateMembership')),
    deactivateMembership: () =>
      Promise.reject(unsupported('deactivateMembership')),
    getInvitationByToken: () =>
      Promise.reject(unsupported('getInvitationByToken')),
    getInvitation: () => Promise.reject(unsupported('getInvitation')),
    listInvitations: () => Promise.reject(unsupported('listInvitations')),
    createInvitation: () => Promise.reject(unsupported('createInvitation')),
    acceptInvitation: () => Promise.reject(unsupported('acceptInvitation')),
    revokeInvitation: () => Promise.reject(unsupported('revokeInvitation')),
    listEvents: () => Promise.reject(unsupported('listEvents')),
    connectApplicationName: () =>
      Promise.reject(unsupported('connectApplicationName')),
    verifyWebhook: () => Promise.reject(unsupported('verifyWebhook')),
    ...overrides,
  };
}
