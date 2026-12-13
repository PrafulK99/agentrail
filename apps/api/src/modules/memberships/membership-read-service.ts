import type {
  OrganizationMemberListResponse,
  PaginationQuery,
} from '@agentrail/contracts';

import type { IdentityContext } from '../../access/access-context-service.js';
import {
  decodeTimestampIdCursor,
  encodeTimestampIdCursor,
} from '../../domain/keyset-cursor.js';
import { listMembershipsPage } from './repository.js';
import { membershipSummary } from './membership-response.js';
import type { MembershipWorkflowContext } from './service-types.js';

export async function listOrganizationMemberships(
  context: MembershipWorkflowContext,
  identity: IdentityContext,
  orgId: string,
  query: PaginationQuery,
): Promise<OrganizationMemberListResponse> {
  await context.authorizeAdmin(identity, orgId);
  const cursor = decodeTimestampIdCursor(
    'organization_memberships',
    query.cursor,
  );
  const rows = await listMembershipsPage(context.database, {
    orgId,
    ...(cursor ? { cursor } : {}),
    limit: query.limit + 1,
  });
  const page = rows.slice(0, query.limit);
  const last = page.at(-1);
  return {
    items: page.map(membershipSummary),
    nextCursor:
      rows.length > query.limit && last
        ? encodeTimestampIdCursor('organization_memberships', {
            createdAt: last.created_at,
            id: last.id,
          })
        : null,
  };
}
