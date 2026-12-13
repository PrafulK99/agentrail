import { z } from 'zod';

import { canonicalUuidSchema } from './common.js';
import {
  displayNameSchema,
  paginatedResponseSchema,
  websiteInputSchema,
} from './common.js';

export const workspaceParamsSchema = z
  .object({ workspaceId: canonicalUuidSchema })
  .strict()
  .meta({ id: 'WorkspaceParams' });

export const workspaceCreateRequestSchema = z
  .object({
    name: displayNameSchema,
    websiteUrl: websiteInputSchema,
  })
  .strict()
  .meta({ id: 'WorkspaceCreateRequest' });

export const workspaceRenameRequestSchema = z
  .object({ name: displayNameSchema })
  .strict()
  .meta({ id: 'WorkspaceRenameRequest' });

export const workspaceSummarySchema = z
  .object({
    id: canonicalUuidSchema,
    orgId: canonicalUuidSchema,
    name: displayNameSchema,
    websiteUrl: z.url({ protocol: /^https?$/ }),
    normalizedDomain: z.string().min(1).max(253),
  })
  .strict()
  .meta({ id: 'WorkspaceSummary' });

export const workspaceResponseSchema = workspaceSummarySchema
  .extend({ ingestionKey: z.string().min(1).max(255) })
  .meta({ id: 'WorkspaceResponse' });

export const workspaceListResponseSchema = paginatedResponseSchema(
  workspaceSummarySchema,
  'WorkspaceListResponse',
);

export const workspaceDeletionResponseSchema = z
  .object({
    deletedWorkspaceId: canonicalUuidSchema,
    fallbackWorkspace: workspaceSummarySchema,
  })
  .strict()
  .meta({ id: 'WorkspaceDeletionResponse' });

export type WorkspaceParams = z.infer<typeof workspaceParamsSchema>;
export type WorkspaceCreateRequest = z.infer<
  typeof workspaceCreateRequestSchema
>;
export type WorkspaceRenameRequest = z.infer<
  typeof workspaceRenameRequestSchema
>;
export type WorkspaceSummary = z.infer<typeof workspaceSummarySchema>;
export type WorkspaceResponse = z.infer<typeof workspaceResponseSchema>;
export type WorkspaceListResponse = z.infer<typeof workspaceListResponseSchema>;
export type WorkspaceDeletionResponse = z.infer<
  typeof workspaceDeletionResponseSchema
>;
