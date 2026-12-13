import { z } from 'zod';

import { canonicalEmailSchema, canonicalUuidSchema } from './common.js';

export const defaultSwitchCandidateSchema = z
  .object({
    orgId: canonicalUuidSchema,
    workspaceId: canonicalUuidSchema,
  })
  .strict()
  .meta({ id: 'DefaultSwitchCandidate' });

export const identityBootstrapResponseSchema = z
  .object({
    userId: canonicalUuidSchema,
    email: canonicalEmailSchema,
    canCreateOrganization: z.boolean(),
    /**
     * Sign-up asks for an invite code, and this person has neither been let
     * in nor created an organization: they enter a code or ask for one
     * before they can create one. Joining by an invitation needs no code.
     */
    inviteCodeRequired: z.boolean(),
    /**
     * Whether sign-up asks for invite codes at all, for everyone: while it
     * does not, a code to share lets nobody in, so none is offered.
     */
    inviteCodesEnabled: z.boolean(),
    pendingInvitationCount: z.number().int().nonnegative(),
    defaultSwitchCandidate: defaultSwitchCandidateSchema.optional(),
  })
  .strict()
  .meta({ id: 'IdentityBootstrapResponse' });

export type DefaultSwitchCandidate = z.infer<
  typeof defaultSwitchCandidateSchema
>;
export type IdentityBootstrapResponse = z.infer<
  typeof identityBootstrapResponseSchema
>;
