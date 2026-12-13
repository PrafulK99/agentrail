import type { DatabaseExecutor } from '@agentrail/db';

import type { AuditWriter } from '../../audit/audit-writer.js';
import { buildStatusChange } from '../../domain/lifecycle-fields.js';
import { expireElapsedInvitations } from './repository.js';

const INVITATION_EXPIRED = 'invitation.expired';
const INVITATION_EXPIRY_ACTOR = 'invitation_expiry_projection';

export async function expireInvitationsWithAudit(
  executor: DatabaseExecutor,
  input: {
    orgId: string;
    now: Date;
    audits: AuditWriter;
  },
): Promise<void> {
  const expired = await expireElapsedInvitations(executor, {
    orgId: input.orgId,
    now: input.now,
    lifecycle: buildStatusChange({
      status: 'expired',
      changedBy: null,
      now: input.now,
    }),
  });
  for (const { id } of expired) {
    await input.audits.append(executor, {
      orgId: input.orgId,
      attribution: {
        caller: { type: 'system', ref: INVITATION_EXPIRY_ACTOR },
        authorityUserId: null,
        authenticationMode: 'system',
      },
      action: INVITATION_EXPIRED,
      resourceType: 'invitation',
      resourceId: id,
      metadata: { previousStatus: 'pending', nextStatus: 'expired' },
      correlationId: null,
    });
  }
}
