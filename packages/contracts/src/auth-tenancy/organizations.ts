import { z } from 'zod';

import {
  authSyncOutcomeSchema,
  organizationRoleSchema,
} from './closed-values.js';
import {
  canonicalUuidSchema,
  displayNameSchema,
  paginatedResponseSchema,
  websiteInputSchema,
} from './common.js';
import {
  workspaceListResponseSchema,
  workspaceResponseSchema,
  workspaceSummarySchema,
} from './workspaces.js';

export const organizationParamsSchema = z
  .object({ orgId: canonicalUuidSchema })
  .strict()
  .meta({ id: 'OrganizationParams' });

/** The first workspace is named after its website, like the organization. */
export const organizationInitialWorkspaceSchema = z
  .object({ websiteUrl: websiteInputSchema })
  .strict()
  .meta({ id: 'OrganizationInitialWorkspace' });

export const organizationCreateRequestSchema = z
  .object({ initialWorkspace: organizationInitialWorkspaceSchema })
  .strict()
  .meta({ id: 'OrganizationCreateRequest' });

export const organizationRenameRequestSchema = z
  .object({ name: displayNameSchema })
  .strict()
  .meta({ id: 'OrganizationRenameRequest' });

export const organizationSummarySchema = z
  .object({
    id: canonicalUuidSchema,
    name: displayNameSchema,
  })
  .strict()
  .meta({ id: 'OrganizationSummary' });

export const currentUserOrganizationSummarySchema = organizationSummarySchema
  .extend({
    role: organizationRoleSchema,
    // The oldest live workspace. Absent on an API that predates it, and
    // null when the organization has no live workspace. The switcher then
    // shows the name's initial.
    normalizedDomain: z.string().min(1).max(253).nullable().optional(),
  })
  .meta({ id: 'CurrentUserOrganizationSummary' });

export const currentUserOrganizationListResponseSchema =
  paginatedResponseSchema(
    currentUserOrganizationSummarySchema,
    'CurrentUserOrganizationListResponse',
  );

export const organizationResponseSchema = z
  .object({
    organization: organizationSummarySchema,
    authSync: authSyncOutcomeSchema,
    operationId: canonicalUuidSchema.optional(),
  })
  .strict()
  .meta({ id: 'OrganizationResponse' });

export const organizationBootstrapResponseSchema = z
  .object({
    organization: organizationSummarySchema,
    workspace: workspaceResponseSchema,
    authSync: z.literal('converged'),
    operationId: canonicalUuidSchema,
  })
  .strict()
  .meta({ id: 'OrganizationBootstrapResponse' });

export const organizationSwitchRequestSchema = z
  .object({
    targetOrgId: canonicalUuidSchema,
    preferredWorkspaceId: canonicalUuidSchema.optional(),
  })
  .strict()
  .meta({ id: 'OrganizationSwitchRequest' });

export const organizationSwitchPreparationResponseSchema = z
  .object({
    orgId: canonicalUuidSchema,
    externalAuthOrgId: z.string().min(1).max(255),
    workspaceId: canonicalUuidSchema,
  })
  .strict()
  .meta({ id: 'OrganizationSwitchPreparationResponse' });

export const currentContextResponseSchema = z
  .object({
    organization: organizationSummarySchema,
    role: organizationRoleSchema,
    /** The signed-in person's own journey-alert email switch (Settings → Account). */
    journeyAlertEmails: z.boolean(),
    /** Features offered by this installation for the current organization. */
    capabilities: z.array(z.string().min(1).max(64)),
    workspace: workspaceSummarySchema,
    workspaces: workspaceListResponseSchema,
  })
  .strict()
  .meta({ id: 'CurrentContextResponse' });

export type OrganizationParams = z.infer<typeof organizationParamsSchema>;
export type OrganizationCreateRequest = z.infer<
  typeof organizationCreateRequestSchema
>;
export type OrganizationRenameRequest = z.infer<
  typeof organizationRenameRequestSchema
>;
export type OrganizationSummary = z.infer<typeof organizationSummarySchema>;
export type CurrentUserOrganizationListResponse = z.infer<
  typeof currentUserOrganizationListResponseSchema
>;
export type OrganizationResponse = z.infer<typeof organizationResponseSchema>;
export type OrganizationBootstrapResponse = z.infer<
  typeof organizationBootstrapResponseSchema
>;
export type OrganizationSwitchRequest = z.infer<
  typeof organizationSwitchRequestSchema
>;
export type OrganizationSwitchPreparationResponse = z.infer<
  typeof organizationSwitchPreparationResponseSchema
>;
export type CurrentContextResponse = z.infer<
  typeof currentContextResponseSchema
>;
