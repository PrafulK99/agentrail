import { z } from 'zod';

const emailSchema = z.email().max(320);
// Long enough to resist guessing, bounded so hashing stays cheap to refuse.
const passwordSchema = z.string().min(8).max(256);
const oneTimeTokenSchema = z.string().min(1).max(256);
const organizationIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,128}$/u)
  .describe("The organization's directory ID the session should act in.");

export const signUpRequestSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
});

export const logInRequestSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(256),
  organizationId: organizationIdSchema.optional(),
});

export const refreshRequestSchema = z.object({
  organizationId: organizationIdSchema.optional(),
});

export const csrfHeadersSchema = z.object({
  'x-csrf-token': z.string().min(1).max(256),
});

export const emailRequestSchema = z.object({ email: emailSchema });

export const tokenRequestSchema = z.object({ token: oneTimeTokenSchema });

export const passwordResetConfirmRequestSchema = z.object({
  token: oneTimeTokenSchema,
  password: passwordSchema,
});

export const sessionResponseSchema = z.object({
  accessToken: z.string(),
  accessTokenExpiresAt: z.iso.datetime(),
  csrfToken: z.string(),
  sessionExpiresAt: z.iso.datetime(),
  organizationId: z.string().nullable(),
});

export const acceptedResponseSchema = z.object({
  status: z.literal('accepted'),
});
