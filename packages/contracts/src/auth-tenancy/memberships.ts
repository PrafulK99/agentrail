import { z } from 'zod';

import {
  authSyncOutcomeSchema,
  membershipStatusSchema,
  organizationRoleSchema,
} from './closed-values.js';
import {
  canonicalDateTimeSchema,
  canonicalEmailSchema,
  canonicalUuidSchema,
  paginatedResponseSchema,
} from './common.js';
import { currentContextResponseSchema } from './organizations.js';

export const membershipParamsSchema = z
  .object({
    orgId: canonicalUuidSchema,
    membershipId: canonicalUuidSchema,
  })
  .strict()
  .meta({ id: 'MembershipParams' });

export const membershipRoleUpdateRequestSchema = z
  .object({ role: organizationRoleSchema })
  .strict()
  .meta({ id: 'MembershipRoleUpdateRequest' });

export const organizationMemberSummarySchema = z
  .object({
    id: canonicalUuidSchema,
    orgId: canonicalUuidSchema,
    userId: canonicalUuidSchema,
    email: canonicalEmailSchema,
    role: organizationRoleSchema,
    status: membershipStatusSchema,
    createdAt: canonicalDateTimeSchema,
  })
  .strict()
  .meta({ id: 'OrganizationMemberSummary' });

export const organizationMemberListResponseSchema = paginatedResponseSchema(
  organizationMemberSummarySchema,
  'OrganizationMemberListResponse',
);

export const organizationMembershipMutationResponseSchema = z
  .object({
    membership: organizationMemberSummarySchema,
    authSync: authSyncOutcomeSchema,
    operationId: canonicalUuidSchema,
  })
  .strict()
  .meta({ id: 'OrganizationMembershipMutationResponse' });

export const leaveOrganizationResponseSchema = z
  .object({
    membership: organizationMemberSummarySchema,
    authSync: authSyncOutcomeSchema,
    operationId: canonicalUuidSchema,
    nextContext: currentContextResponseSchema.nullable(),
  })
  .strict()
  .meta({ id: 'LeaveOrganizationResponse' });

export type MembershipParams = z.infer<typeof membershipParamsSchema>;
export type MembershipRoleUpdateRequest = z.infer<
  typeof membershipRoleUpdateRequestSchema
>;
export type OrganizationMemberSummary = z.infer<
  typeof organizationMemberSummarySchema
>;
export type OrganizationMemberListResponse = z.infer<
  typeof organizationMemberListResponseSchema
>;
export type OrganizationMembershipMutationResponse = z.infer<
  typeof organizationMembershipMutationResponseSchema
>;
export type LeaveOrganizationResponse = z.infer<
  typeof leaveOrganizationResponseSchema
>;
