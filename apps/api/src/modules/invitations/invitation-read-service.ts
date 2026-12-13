import type {
  InvitationLink,
  OrganizationInvitationListResponse,
  PaginationQuery,
  PendingInvitationListResponse,
} from '@agentrail/contracts';

import type { IdentityContext } from '../../access/access-context-service.js';
import {
  decodeTimestampIdCursor,
  encodeTimestampIdCursor,
} from '../../domain/keyset-cursor.js';
import { ExternalAuthAdapterError } from '../../ports/external-auth-error.js';
import { expireInvitationsWithAudit } from './expire-invitations.js';
import {
  findPendingInvitationLink,
  findUser,
  listOrganizationInvitationsPage,
  listPendingInvitationsPage,
} from './repository.js';
import {
  InvitationAccountMismatchError,
  invitationSummary,
} from './invitation-response.js';
import type { InvitationWorkflowContext } from './service-types.js';

export function createInvitationReadService(
  context: InvitationWorkflowContext,
) {
  const { database, accessContext, audits, externalAuth, now } = context;

  return {
    async getLink(
      orgId: string,
      invitationId: string,
    ): Promise<InvitationLink | null> {
      const row = await findPendingInvitationLink(database, {
        orgId,
        invitationId,
        now: now(),
      });
      if (!row?.external_auth_id) return null;
      try {
        const invitation = await externalAuth.getInvitation(
          row.external_auth_id,
        );
        return invitation.status === 'pending'
          ? { url: invitation.acceptanceUrl }
          : null;
      } catch (error) {
        if (
          error instanceof ExternalAuthAdapterError &&
          error.kind === 'not_found'
        )
          return null;
        throw error;
      }
    },

    async listPending(
      identity: IdentityContext,
      query: PaginationQuery,
    ): Promise<PendingInvitationListResponse> {
      const user = await findUser(database, identity.userId);
      if (!user || user.status !== 'active') {
        throw new InvitationAccountMismatchError();
      }
      const cursor = decodeTimestampIdCursor(
        'pending_invitations',
        query.cursor,
      );
      const rows = await listPendingInvitationsPage(database, {
        email: user.email,
        now: now(),
        ...(cursor ? { cursor } : {}),
        limit: query.limit + 1,
      });
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);
      return {
        items: page.map((row) => ({
          id: row.id,
          orgId: row.org_id,
          email: row.email,
          role: row.role,
          status: 'pending',
          expiresAt: row.expires_at.toISOString(),
          organization: {
            id: row.org_id,
            name: row.org_name,
          },
        })),
        nextCursor:
          rows.length > query.limit && last
            ? encodeTimestampIdCursor('pending_invitations', {
                createdAt: last.expires_at,
                id: last.id,
              })
            : null,
      };
    },

    async listOrganization(
      identity: IdentityContext,
      orgId: string,
      query: PaginationQuery,
    ): Promise<OrganizationInvitationListResponse> {
      const access = await accessContext.requireOrganization(
        database,
        identity.principal,
        orgId,
      );
      accessContext.requireAdmin(access);
      const changedAt = now();
      await database
        .transaction()
        .execute((tx) =>
          expireInvitationsWithAudit(tx, { orgId, now: changedAt, audits }),
        );
      const cursor = decodeTimestampIdCursor(
        'organization_invitations',
        query.cursor,
      );
      const rows = await listOrganizationInvitationsPage(database, {
        orgId,
        ...(cursor ? { cursor } : {}),
        limit: query.limit + 1,
      });
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);
      return {
        items: page.map(invitationSummary),
        nextCursor:
          rows.length > query.limit && last
            ? encodeTimestampIdCursor('organization_invitations', {
                createdAt: last.created_at,
                id: last.id,
              })
            : null,
      };
    },
  };
}
