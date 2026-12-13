import { z } from 'zod';

import { signupAdmissionSourceSchema } from './closed-values.js';
import {
  canonicalDateTimeSchema,
  canonicalEmailSchema,
  canonicalUuidSchema,
  cursorSchema,
  paginatedResponseSchema,
} from './common.js';

/**
 * Invite codes. A code is eight
 * Crockford base32 characters, stored without separators and shown as two
 * groups of four: `K7QM3XRF` reads `K7QM-3XRF`.
 */
export const INVITE_CODE_PATTERN = /^[0-9A-HJKMNP-TV-Z]{8}$/;

/**
 * A code as someone typed it, in the form it is stored: any case, with or
 * without the dash and spaces, and the letters Crockford base32 reads as
 * digits (I and L as 1, O as 0) read the same way. The result may still not
 * be a code; `INVITE_CODE_PATTERN` says whether it is.
 */
export function normalizeInviteCode(typed: string): string {
  return typed
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/[IL]/g, '1')
    .replace(/O/g, '0');
}

/** A stored code as people read it: `K7QM3XRF` as `K7QM-3XRF`. */
export function formatInviteCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

export const inviteCodeSchema = z.string().regex(INVITE_CODE_PATTERN);

export const inviteCodeRedemptionRequestSchema = z
  .object({ code: z.string().trim().min(1).max(40) })
  .strict()
  .meta({ id: 'InviteCodeRedemptionRequest' });

/** When the caller was let in: by this redemption, or earlier. */
export const signupAdmissionSchema = z
  .object({ admittedAt: canonicalDateTimeSchema })
  .strict()
  .meta({ id: 'SignupAdmission' });

/** When the caller asked for an invite; null when they have not. */
export const inviteRequestStateSchema = z
  .object({ requestedAt: canonicalDateTimeSchema.nullable() })
  .strict()
  .meta({ id: 'InviteRequestState' });

/** The caller's own code, to share. It has no limit. */
export const myInviteCodeSchema = z
  .object({
    code: inviteCodeSchema,
    redemptionCount: z.number().int().nonnegative(),
  })
  .strict()
  .meta({ id: 'MyInviteCode' });

export const myInviteCodeStateSchema = z
  .object({ inviteCode: myInviteCodeSchema.nullable() })
  .strict()
  .meta({ id: 'MyInviteCodeState' });

// What the admin panel reads and does (`/admin/invite-*`).

const userReferenceSchema = z
  .object({ id: canonicalUuidSchema, email: canonicalEmailSchema })
  .strict();

/**
 * Ours have a label and a limit; a person's has an owner and neither. A
 * revoked code lets nobody else in; whoever it let in stays in.
 */
export const adminInviteCodeSchema = z
  .object({
    id: canonicalUuidSchema,
    code: inviteCodeSchema,
    label: z.string().nullable(),
    owner: userReferenceSchema.nullable(),
    maxRedemptions: z.number().int().positive().nullable(),
    redemptionCount: z.number().int().nonnegative(),
    revokedAt: canonicalDateTimeSchema.nullable(),
    createdAt: canonicalDateTimeSchema,
  })
  .strict()
  .meta({ id: 'AdminInviteCode' });

const adminPageQuery = {
  cursor: cursorSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
};

/** Every code, ours and people's, the newest first. */
export const adminInviteCodeListQuerySchema = z
  .object(adminPageQuery)
  .strict()
  .meta({ id: 'AdminInviteCodeListQuery' });

export const adminInviteCodeListSchema = paginatedResponseSchema(
  adminInviteCodeSchema,
  'AdminInviteCodeList',
);

export const adminInviteCodeParamsSchema = z
  .object({ codeId: canonicalUuidSchema })
  .strict()
  .meta({ id: 'AdminInviteCodeParams' });

/** One of ours: what it is for, and how many people it may let in. */
export const adminInviteCodeCreateRequestSchema = z
  .object({
    label: z.string().trim().min(1).max(100),
    maxRedemptions: z.number().int().min(1).max(100_000),
  })
  .strict()
  .meta({ id: 'AdminInviteCodeCreateRequest' });

export const adminInviteCodeDetailQuerySchema = z
  .object({ redemptionsCursor: cursorSchema.optional() })
  .strict()
  .meta({ id: 'AdminInviteCodeDetailQuery' });

/** The code, and who it let in, the earliest first. */
export const adminInviteCodeDetailSchema = z
  .object({
    inviteCode: adminInviteCodeSchema,
    redemptions: paginatedResponseSchema(
      z
        .object({
          user: userReferenceSchema,
          redeemedAt: canonicalDateTimeSchema,
        })
        .strict(),
      'AdminInviteCodeRedemptionPage',
    ),
  })
  .strict()
  .meta({ id: 'AdminInviteCodeDetail' });

/** The requests still waiting, the oldest first. */
export const adminInviteRequestListQuerySchema = z
  .object(adminPageQuery)
  .strict()
  .meta({ id: 'AdminInviteRequestListQuery' });

export const adminInviteRequestSchema = z
  .object({
    user: userReferenceSchema,
    requestedAt: canonicalDateTimeSchema,
  })
  .strict()
  .meta({ id: 'AdminInviteRequest' });

export const adminInviteRequestListSchema = paginatedResponseSchema(
  adminInviteRequestSchema,
  'AdminInviteRequestList',
);

export const adminInviteRequestParamsSchema = z
  .object({ userId: canonicalUuidSchema })
  .strict()
  .meta({ id: 'AdminInviteRequestParams' });

/**
 * `approved`: let in by this approval, and emailed. `already_admitted`:
 * let in before it, by a code or an earlier approval; nothing is sent.
 */
export const adminInviteRequestApprovalSchema = z
  .object({ outcome: z.enum(['approved', 'already_admitted']) })
  .strict()
  .meta({ id: 'AdminInviteRequestApproval' });

/** On a user's page: how they got in, what they asked, and their own code. */
export const adminUserSignupAccessSchema = z
  .object({
    admission: z
      .object({
        source: signupAdmissionSourceSchema,
        admittedAt: canonicalDateTimeSchema,
        /** The code they redeemed, and its owner when it was a person's. */
        inviteCode: z
          .object({
            id: canonicalUuidSchema,
            code: inviteCodeSchema,
            owner: userReferenceSchema.nullable(),
          })
          .strict()
          .nullable(),
      })
      .strict()
      .nullable(),
    inviteRequestedAt: canonicalDateTimeSchema.nullable(),
    /** Their own code still in use, if they have made one. */
    inviteCode: z
      .object({
        id: canonicalUuidSchema,
        code: inviteCodeSchema,
        redemptionCount: z.number().int().nonnegative(),
      })
      .strict()
      .nullable(),
  })
  .strict()
  .meta({ id: 'AdminUserSignupAccess' });

export type InviteCodeRedemptionRequest = z.infer<
  typeof inviteCodeRedemptionRequestSchema
>;
export type SignupAdmission = z.infer<typeof signupAdmissionSchema>;
export type InviteRequestState = z.infer<typeof inviteRequestStateSchema>;
export type MyInviteCode = z.infer<typeof myInviteCodeSchema>;
export type MyInviteCodeState = z.infer<typeof myInviteCodeStateSchema>;
export type AdminInviteCode = z.infer<typeof adminInviteCodeSchema>;
export type AdminInviteCodeList = z.infer<typeof adminInviteCodeListSchema>;
export type AdminInviteCodeListQuery = z.infer<
  typeof adminInviteCodeListQuerySchema
>;
export type AdminInviteCodeCreateRequest = z.infer<
  typeof adminInviteCodeCreateRequestSchema
>;
export type AdminInviteCodeDetailQuery = z.infer<
  typeof adminInviteCodeDetailQuerySchema
>;
export type AdminInviteCodeDetail = z.infer<typeof adminInviteCodeDetailSchema>;
export type AdminInviteRequest = z.infer<typeof adminInviteRequestSchema>;
export type AdminInviteRequestList = z.infer<
  typeof adminInviteRequestListSchema
>;
export type AdminInviteRequestListQuery = z.infer<
  typeof adminInviteRequestListQuerySchema
>;
export type AdminInviteRequestApproval = z.infer<
  typeof adminInviteRequestApprovalSchema
>;
export type AdminUserSignupAccess = z.infer<typeof adminUserSignupAccessSchema>;
