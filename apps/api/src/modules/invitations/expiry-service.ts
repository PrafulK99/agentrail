import type { DatabaseRuntime } from '@agentrail/db';

import { auditWriter, type AuditWriter } from '../../audit/audit-writer.js';
import { buildStatusChange } from '../../domain/lifecycle-fields.js';
import {
  expireLockedInvitation,
  findElapsedInvitationCandidates,
  lockEligibleInvitationExpiryRows,
  lockOrganizationForInvitationExpiry,
} from './repository.js';

const INVITATION_EXPIRED = 'invitation.expired';
const INVITATION_EXPIRY_ACTOR = 'invitation_expiry_projection';

export interface InvitationExpiryService {
  expireBatch(input: {
    now: Date;
    limit: number;
  }): Promise<{ expiredCount: number }>;
}

export function createInvitationExpiryService(input: {
  database: DatabaseRuntime['db'];
  audits?: AuditWriter;
}): InvitationExpiryService {
  const audits = input.audits ?? auditWriter;
  return {
    async expireBatch({ now, limit }) {
      const candidates = await findElapsedInvitationCandidates(input.database, {
        now,
        limit,
      });
      const byOrganization = Map.groupBy(
        candidates,
        (candidate) => candidate.orgId,
      );
      const orgIds = [...byOrganization.keys()].sort();
      let expiredCount = 0;

      for (const orgId of orgIds) {
        const invitationIds =
          byOrganization.get(orgId)?.map(({ id }) => id) ?? [];
        expiredCount += await input.database
          .transaction()
          .execute(async (transaction) => {
            const organization = await lockOrganizationForInvitationExpiry(
              transaction,
              orgId,
            );
            if (!organization) return 0;
            const locked = await lockEligibleInvitationExpiryRows(transaction, {
              orgId,
              invitationIds,
              now,
            });
            let organizationExpiredCount = 0;
            for (const invitation of locked) {
              const transitioned = await expireLockedInvitation(transaction, {
                invitationId: invitation.id,
                lifecycle: buildStatusChange({
                  status: 'expired',
                  changedBy: null,
                  now,
                }),
              });
              if (!transitioned) continue;
              organizationExpiredCount += 1;
              await audits.append(transaction, {
                orgId,
                attribution: {
                  caller: { type: 'system', ref: INVITATION_EXPIRY_ACTOR },
                  authorityUserId: null,
                  authenticationMode: 'system',
                },
                action: INVITATION_EXPIRED,
                resourceType: 'invitation',
                resourceId: invitation.id,
                metadata: { previousStatus: 'pending', nextStatus: 'expired' },
                correlationId: null,
              });
            }
            return organizationExpiredCount;
          });
      }
      return { expiredCount };
    },
  };
}
