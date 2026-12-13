import type {
  DatabaseRuntime,
  InvitationStatus,
  MembershipStatus,
} from '@agentrail/db';

import { normalizeEmail } from '../../domain/normalize-email.js';
import { ExternalAuthAdapterError } from '../../ports/external-auth-error.js';
import type {
  ExternalAuthInvitation,
  ExternalAuthInvitationStatus,
  ExternalAuthMembership,
  ExternalAuthMembershipStatus,
  IdentityDirectory,
} from '../../ports/external-auth.js';
import {
  invitationIdOfToken,
  invitationTokenOf,
  localMembershipIdOf,
  localOrganizationIdOf,
  newLocalInvitationId,
} from './ids.js';
import {
  acceptInvitationInDirectory,
  findInvitationAcceptedInDirectory,
  findInvitationForDirectory,
  findMembershipByExternalAuthId,
  findMembershipForDirectory,
  findOrganizationForDirectory,
  findUserWithCredentialsByExternalAuthId,
  listInvitationsForDirectory,
} from './repository.js';

type InvitationRow = NonNullable<
  Awaited<ReturnType<typeof findInvitationForDirectory>>
>;

/**
 * Core's own identity directory: PostgreSQL is the record, so there is no
 * second system to call or to fall out of step with.
 *
 * Each read answers from the identity tables Core's services already keep.
 * Each write answers with the record as it will be once the service that
 * asked commits the change in its next transaction, as WorkOS would answer
 * with the record it changed: the side effect is the service's own write,
 * made locally. IDs are derived where the record already has an identity
 * (an organization, a membership), so asking again finds the same one.
 */
export interface LocalIdentityDirectoryDependencies {
  readonly database: DatabaseRuntime['db'];
  /** Signs the token in each invitation's acceptance link. */
  readonly invitationKey: Buffer;
  /** Where an invitation's acceptance link opens: the web app's origin. */
  readonly webAppUrl: string;
  readonly now?: () => Date;
}

const localError = (kind: ExternalAuthAdapterError['kind']) =>
  new ExternalAuthAdapterError(kind, null, null, null, { provider: 'local' });

function invitationStatusOf(
  status: InvitationStatus,
  expiresAt: Date | null,
  directoryAcceptedAt: Date | null,
  now: Date,
): ExternalAuthInvitationStatus {
  switch (status) {
    case 'pending':
      // Accepted in the directory, not yet finalized by the service: the
      // directory's answer is accepted, as WorkOS's is.
      if (directoryAcceptedAt !== null) return 'accepted';
      return expiresAt !== null && expiresAt <= now ? 'expired' : 'pending';
    case 'accepted':
      return 'accepted';
    case 'expired':
      return 'expired';
    case 'revoked':
    case 'declined':
    case 'failed':
    case 'issuing':
      return 'revoked';
  }
}

function membershipStatusOf(
  status: MembershipStatus,
): ExternalAuthMembershipStatus {
  return status;
}

export function createLocalIdentityDirectory({
  database,
  invitationKey,
  webAppUrl,
  now = () => new Date(),
}: LocalIdentityDirectoryDependencies): IdentityDirectory {
  const acceptanceUrlOf = (invitationId: string) => {
    const url = new URL('/invitations/accept', webAppUrl);
    url.searchParams.set(
      'invitation_token',
      invitationTokenOf(invitationId, invitationKey),
    );
    return url.href;
  };

  const invitationFromRow = (
    row: InvitationRow,
    at: Date,
  ): ExternalAuthInvitation | undefined => {
    if (!row.external_auth_id) return undefined;
    const status = invitationStatusOf(
      row.status,
      row.expires_at,
      row.directory_accepted_at,
      at,
    );
    return {
      externalAuthId: row.external_auth_id,
      externalOrgId: row.org_external_auth_id,
      email: row.email,
      role: row.role,
      status,
      issuedAt: row.created_at,
      expiresAt: row.expires_at ?? row.created_at,
      inviterExternalUserId: row.inviter_external_auth_id,
      acceptedExternalUserId:
        status === 'accepted' ? row.invitee_external_auth_id : null,
      updatedAt: row.directory_accepted_at ?? row.updated_at,
    };
  };

  const invitationOf = async (
    externalAuthId: string,
  ): Promise<ExternalAuthInvitation> => {
    const row = await findInvitationForDirectory(database, externalAuthId);
    const invitation = row ? invitationFromRow(row, now()) : undefined;
    if (!invitation) throw localError('not_found');
    return invitation;
  };

  return {
    async getUser(externalUserId) {
      const user = await findUserWithCredentialsByExternalAuthId(
        database,
        externalUserId,
      );
      if (!user) throw localError('not_found');
      return {
        externalAuthId: user.external_auth_id,
        email: user.email,
        emailVerified: user.email_verified_at !== null,
        updatedAt: user.credentials_updated_at ?? user.updated_at,
      };
    },

    async getOrganizationByExternalId(externalId) {
      const organization = await findOrganizationForDirectory(database, {
        orgId: externalId,
      });
      // Not yet set up: as the provider has no organization until asked.
      if (!organization?.external_auth_id) return null;
      return {
        externalAuthId: organization.external_auth_id,
        externalId: organization.id,
        name: organization.name,
        updatedAt: organization.updated_at,
      };
    },

    createOrganization(input) {
      return Promise.resolve({
        externalAuthId: localOrganizationIdOf(input.externalId),
        externalId: input.externalId,
        name: input.name,
        updatedAt: now(),
      });
    },

    async updateOrganization(input) {
      const organization = await findOrganizationForDirectory(database, {
        externalAuthId: input.externalAuthId,
      });
      if (!organization) throw localError('not_found');
      return {
        externalAuthId: input.externalAuthId,
        externalId: organization.id,
        name: input.name,
        updatedAt: now(),
      };
    },

    async listMemberships(input) {
      const statuses = input.statuses ?? ['active'];
      if (input.externalUserId === undefined) {
        // Every caller names the person; a whole organization's list is the
        // provider's alone to answer.
        throw localError('invalid_request');
      }
      const key = {
        externalOrgId: input.externalOrgId,
        externalUserId: input.externalUserId,
      };
      const [row, accepting] = await Promise.all([
        findMembershipForDirectory(database, key),
        findInvitationAcceptedInDirectory(database, key),
      ]);
      let membership: ExternalAuthMembership | undefined;
      if (accepting) {
        membership = {
          externalAuthId:
            row?.external_auth_id ??
            localMembershipIdOf(input.externalOrgId, input.externalUserId),
          externalOrgId: input.externalOrgId,
          externalUserId: input.externalUserId,
          role: accepting.role,
          status: 'active',
          updatedAt: now(),
        };
      } else if (row) {
        membership = {
          externalAuthId: row.external_auth_id,
          externalOrgId: input.externalOrgId,
          externalUserId: input.externalUserId,
          role: row.role,
          status: membershipStatusOf(row.status),
          updatedAt: row.updated_at,
        };
      }
      return membership && statuses.includes(membership.status)
        ? [membership]
        : [];
    },

    createMembership(input) {
      return Promise.resolve({
        externalAuthId: localMembershipIdOf(
          input.externalOrgId,
          input.externalUserId,
        ),
        externalOrgId: input.externalOrgId,
        externalUserId: input.externalUserId,
        role: input.role,
        status: 'active',
        updatedAt: now(),
      });
    },

    async updateMembership(input) {
      const row = await findMembershipByExternalAuthId(
        database,
        input.externalMembershipId,
      );
      if (!row?.org_external_auth_id) throw localError('not_found');
      return {
        externalAuthId: row.external_auth_id,
        externalOrgId: row.org_external_auth_id,
        externalUserId: row.user_external_auth_id,
        role: input.role,
        status: 'active',
        updatedAt: now(),
      };
    },

    async deactivateMembership(externalMembershipId) {
      const row = await findMembershipByExternalAuthId(
        database,
        externalMembershipId,
      );
      if (!row?.org_external_auth_id) throw localError('not_found');
      return {
        externalAuthId: row.external_auth_id,
        externalOrgId: row.org_external_auth_id,
        externalUserId: row.user_external_auth_id,
        role: row.role,
        status: 'inactive',
        updatedAt: now(),
      };
    },

    async getInvitationByToken(token) {
      const invitationId = invitationIdOfToken(token, invitationKey);
      if (invitationId === undefined) throw localError('not_found');
      return invitationOf(invitationId);
    },

    async getInvitation(externalInvitationId) {
      const invitation = await invitationOf(externalInvitationId);
      return {
        ...invitation,
        acceptanceUrl: acceptanceUrlOf(externalInvitationId),
      };
    },

    async listInvitations(input) {
      const rows = await listInvitationsForDirectory(database, {
        externalOrgId: input.externalOrgId,
        ...(input.email !== undefined
          ? { email: normalizeEmail(input.email) }
          : {}),
      });
      const at = now();
      return rows.flatMap((row) => {
        const invitation = invitationFromRow(row, at);
        return invitation ? [invitation] : [];
      });
    },

    createInvitation(input) {
      const issuedAt = now();
      const externalAuthId = newLocalInvitationId();
      return Promise.resolve({
        externalAuthId,
        externalOrgId: input.externalOrgId,
        email: input.email,
        role: input.role,
        status: 'pending',
        issuedAt,
        expiresAt: new Date(
          issuedAt.getTime() + input.expiresInDays * 24 * 60 * 60 * 1000,
        ),
        inviterExternalUserId: input.inviterExternalUserId ?? null,
        acceptedExternalUserId: null,
        updatedAt: issuedAt,
        acceptanceUrl: acceptanceUrlOf(externalAuthId),
      });
    },

    async acceptInvitation(externalInvitationId) {
      // Persisted at once, so a retried or recovering acceptance finds it
      // accepted, and only an accepted invitation projects a membership.
      const accepted = await acceptInvitationInDirectory(database, {
        externalAuthId: externalInvitationId,
        now: now(),
      });
      if (!accepted) {
        await invitationOf(externalInvitationId);
        throw localError('conflict_or_invalid_state');
      }
      return invitationOf(externalInvitationId);
    },

    async revokeInvitation(externalInvitationId) {
      const invitation = await invitationOf(externalInvitationId);
      if (invitation.status === 'accepted') {
        throw localError('conflict_or_invalid_state');
      }
      return { ...invitation, status: 'revoked', updatedAt: now() };
    },

    // Core's own sign-in server names connected apps itself; with it, the
    // agent-access service never asks the directory.
    connectApplicationName() {
      return Promise.reject(localError('not_found'));
    },
  };
}
