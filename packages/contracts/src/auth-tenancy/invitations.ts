import { z } from 'zod';

import {
  authSyncOutcomeSchema,
  notificationDeliveryOutcomeSchema,
  organizationRoleSchema,
  publicInvitationStatusSchema,
} from './closed-values.js';
import {
  canonicalDateTimeSchema,
  canonicalEmailSchema,
  canonicalUuidSchema,
  paginatedResponseSchema,
} from './common.js';
import {
  currentContextResponseSchema,
  organizationSummarySchema,
} from './organizations.js';
import { organizationMemberSummarySchema } from './memberships.js';

export const invitationParamsSchema = z
  .object({ invitationId: canonicalUuidSchema })
  .strict()
  .meta({ id: 'InvitationParams' });

export const organizationInvitationParamsSchema = z
  .object({
    orgId: canonicalUuidSchema,
    invitationId: canonicalUuidSchema,
  })
  .strict()
  .meta({ id: 'OrganizationInvitationParams' });

export const invitationCreateRequestSchema = z
  .object({
    email: canonicalEmailSchema,
    role: organizationRoleSchema.default('member'),
  })
  .strict()
  .meta({ id: 'InvitationCreateRequest' });

export const invitationAcceptanceRequestSchema = z
  .object({ token: z.string().min(1).max(4_096) })
  .strict()
  .meta({ id: 'InvitationAcceptanceRequest' });

export const invitationLinkSchema = z
  .strictObject({ url: z.url({ protocol: /^https$/ }) })
  .meta({ id: 'InvitationLink' });

export type InvitationLink = z.infer<typeof invitationLinkSchema>;

export const invitationSummarySchema = z
  .object({
    id: canonicalUuidSchema,
    orgId: canonicalUuidSchema,
    email: canonicalEmailSchema,
    role: organizationRoleSchema,
    status: publicInvitationStatusSchema,
    expiresAt: canonicalDateTimeSchema,
  })
  .strict()
  .meta({ id: 'InvitationSummary' });

export const pendingInvitationSummarySchema = invitationSummarySchema
  .extend({ organization: organizationSummarySchema })
  .meta({ id: 'PendingInvitationSummary' });

export const pendingInvitationListResponseSchema = paginatedResponseSchema(
  pendingInvitationSummarySchema,
  'PendingInvitationListResponse',
);

export const organizationInvitationListResponseSchema = paginatedResponseSchema(
  invitationSummarySchema,
  'OrganizationInvitationListResponse',
);

export const invitationResponseSchema = z
  .object({
    invitation: invitationSummarySchema,
    authSync: authSyncOutcomeSchema,
    operationId: canonicalUuidSchema,
    notificationDelivery: notificationDeliveryOutcomeSchema.optional(),
  })
  .strict()
  .meta({ id: 'InvitationResponse' });

export const invitationAcceptanceResponseSchema = z
  .object({
    invitation: invitationSummarySchema,
    membership: organizationMemberSummarySchema,
    context: currentContextResponseSchema,
    authSync: z.literal('converged'),
    operationId: canonicalUuidSchema,
  })
  .strict()
  .meta({ id: 'InvitationAcceptanceResponse' });

export type InvitationParams = z.infer<typeof invitationParamsSchema>;
export type OrganizationInvitationParams = z.infer<
  typeof organizationInvitationParamsSchema
>;
export type InvitationCreateRequest = z.infer<
  typeof invitationCreateRequestSchema
>;
export type InvitationAcceptanceRequest = z.infer<
  typeof invitationAcceptanceRequestSchema
>;
export type InvitationSummary = z.infer<typeof invitationSummarySchema>;
export type PendingInvitationListResponse = z.infer<
  typeof pendingInvitationListResponseSchema
>;
export type OrganizationInvitationListResponse = z.infer<
  typeof organizationInvitationListResponseSchema
>;
export type InvitationResponse = z.infer<typeof invitationResponseSchema>;
export type InvitationAcceptanceResponse = z.infer<
  typeof invitationAcceptanceResponseSchema
>;
