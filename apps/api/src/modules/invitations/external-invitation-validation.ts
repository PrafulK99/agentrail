import { normalizeEmail } from '../../domain/normalize-email.js';
import { ExternalAuthAdapterError } from '../../ports/external-auth-error.js';
import type { ExternalAuthInvitation } from '../../ports/external-auth.js';

export function requireConfirmedInvitationRevocation(
  invitation: ExternalAuthInvitation,
  expected: {
    externalAuthId: string;
    externalOrgId: string;
    email: string;
    role: string;
  },
): void {
  if (
    invitation.externalAuthId !== expected.externalAuthId ||
    invitation.externalOrgId !== expected.externalOrgId ||
    normalizeEmail(invitation.email) !== expected.email ||
    invitation.role !== expected.role ||
    invitation.status !== 'revoked'
  ) {
    throw new ExternalAuthAdapterError('contract_mismatch');
  }
}

export function requireConfirmedInvitationAcceptance(
  invitation: ExternalAuthInvitation,
  expected: {
    externalAuthId: string;
    externalOrgId: string;
    email: string;
    role: string;
  },
): void {
  if (
    invitation.externalAuthId !== expected.externalAuthId ||
    invitation.externalOrgId !== expected.externalOrgId ||
    normalizeEmail(invitation.email) !== expected.email ||
    invitation.role !== expected.role ||
    invitation.status !== 'accepted'
  ) {
    throw new ExternalAuthAdapterError('contract_mismatch');
  }
}
