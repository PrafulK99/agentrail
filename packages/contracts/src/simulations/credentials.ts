import { z } from 'zod';

import { canonicalUuidSchema } from '../auth-tenancy/common.js';
import type { BrandEntityKind } from '../brand-vaults/closed-values.js';
import { simulationTestCredentialKindSchema } from './closed-values.js';

/**
 * The test-credential routes' HTTP surface (runtime LLD 8.1). A secret goes
 * in and never comes out: the list says which surfaces (or custom workspace
 * API keys) have one, its kind, and a login's account and sign-in page.
 */

export const RESERVED_RUNTIME_ENV_VARS = new Set([
  'OPENAI_BASE_URL',
  'ANTHROPIC_BASE_URL',
  'GEMINI_BASE_URL',
  'GOOGLE_GEMINI_BASE_URL',
  'XAI_BASE_URL',
  'DEEPSEEK_BASE_URL',
  'META_BASE_URL',
  'CURSOR_BASE_URL',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'XAI_API_KEY',
  'DEEPSEEK_API_KEY',
  'META_API_KEY',
  'CURSOR_API_KEY',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'REQUESTS_CA_BUNDLE',
  'CURL_CA_BUNDLE',
  'PATH',
  'HOME',
  'SHELL',
  'USER',
  'TMPDIR',
  'NODE_OPTIONS',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'PYTHONPATH',
]);

export function isReservedRuntimeEnvVar(name: string): boolean {
  const upper = name.toUpperCase();
  return (
    RESERVED_RUNTIME_ENV_VARS.has(upper) ||
    upper.startsWith('ARGUS_') ||
    upper.startsWith('AGENTRAIL_')
  );
}

const normalizedHostSchema = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .transform((raw) => {
    const trimmed = raw.trim().toLowerCase();
    if (trimmed.includes('://')) {
      try {
        return new URL(trimmed).hostname.toLowerCase();
      } catch (error: unknown) {
        if (!(error instanceof TypeError)) throw error;
        return trimmed;
      }
    }
    return trimmed.replace(/\/.*$/, '').replace(/:\d+$/, '');
  })
  .refine(
    (host) => /^[a-z0-9.-]+$/.test(host) && host.includes('.'),
    'Enter a valid hostname (for example api.example.com).',
  );

export const envVarNameSchema = z
  .string()
  .trim()
  .regex(
    /^[A-Z_][A-Z0-9_]{0,127}$/,
    'Environment variable names must use uppercase letters, digits, and underscores.',
  )
  .refine(
    (name) => !isReservedRuntimeEnvVar(name),
    'This environment variable name is reserved by the runtime.',
  );

export const testCredentialWorkspaceParamsSchema = z
  .object({ workspaceId: z.uuid() })
  .strict();

export const testCredentialParamsSchema = z
  .object({ workspaceId: z.uuid(), surfaceEntityId: z.uuid() })
  .strict();

export const manualTestCredentialParamsSchema = z
  .strictObject({
    workspaceId: canonicalUuidSchema,
    credentialId: canonicalUuidSchema,
  })
  .meta({ id: 'ManualTestCredentialParams' });

export const testCredentialPutRequestSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('api_key'), secret: z.string().min(1) }).strict(),
  z
    .object({
      kind: z.literal('login'),
      login: z.string().min(1),
      secret: z.string().min(1),
      signInUrl: z.url({ protocol: /^https?$/ }),
    })
    .strict(),
]);

export const testCredentialSchema = z
  .object({
    surfaceEntityId: z.uuid(),
    kind: simulationTestCredentialKindSchema,
    login: z.string().nullable(),
    signInUrl: z.string().nullable(),
    /**
     * The login or key is Agentrail's own test account, made by brand
     * discovery with the workspace's address; the Access page marks it
     * "Made by Agentrail". False for one a person stored.
     */
    agentrailAccount: z.boolean(),
  })
  .strict()
  .meta({ id: 'TestCredential' });

export const testCredentialListResponseSchema = z
  .object({
    items: z.array(testCredentialSchema),
    nextCursor: z.string().nullable(),
  })
  .strict();

export const testCredentialDeletionResponseSchema = z
  .object({ deletedSurfaceEntityId: z.uuid() })
  .strict();

export const manualTestCredentialCreateRequestSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(120),
    envVar: envVarNameSchema,
    targetHosts: z
      .array(normalizedHostSchema)
      .max(20)
      .overwrite((hosts) => [...new Set(hosts)])
      .default([]),
    secret: z.string().min(1).max(4_096),
  })
  .meta({ id: 'ManualTestCredentialCreateRequest' });

export const manualTestCredentialUpdateRequestSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(120).optional(),
    envVar: envVarNameSchema.optional(),
    targetHosts: z
      .array(normalizedHostSchema)
      .max(20)
      .overwrite((hosts) => [...new Set(hosts)])
      .optional(),
    secret: z.string().min(1).max(4_096).optional(),
  })
  .meta({ id: 'ManualTestCredentialUpdateRequest' });

export const manualTestCredentialSchema = z
  .strictObject({
    id: canonicalUuidSchema,
    name: z.string(),
    envVar: z.string(),
    targetHosts: z.array(z.string()),
    hasSecret: z.literal(true),
  })
  .meta({ id: 'ManualTestCredential' });

export const manualTestCredentialListResponseSchema = z
  .strictObject({
    items: z.array(manualTestCredentialSchema),
  })
  .meta({ id: 'ManualTestCredentialListResponse' });

export const manualTestCredentialDeleteResponseSchema = z
  .strictObject({
    deletedCredentialId: canonicalUuidSchema,
  })
  .meta({ id: 'ManualTestCredentialDeleteResponse' });

export type TestCredentialPutRequest = z.infer<
  typeof testCredentialPutRequestSchema
>;
export type TestCredential = z.infer<typeof testCredentialSchema>;
export type ManualTestCredentialCreateRequest = z.infer<
  typeof manualTestCredentialCreateRequestSchema
>;
export type ManualTestCredentialUpdateRequest = z.infer<
  typeof manualTestCredentialUpdateRequestSchema
>;
export type ManualTestCredential = z.infer<typeof manualTestCredentialSchema>;
export type ManualTestCredentialListResponse = z.infer<
  typeof manualTestCredentialListResponseSchema
>;
export type ManualTestCredentialDeleteResponse = z.infer<
  typeof manualTestCredentialDeleteResponseSchema
>;

/**
 * The test credential kinds a product surface takes: a key for an API; a
 * login, or an emailed-code login, for a web app and for the sign-up surface
 * of a product whose account is made by requests; and a key or a login for an
 * MCP server -- a bearer key, or the test account its OAuth sign-in uses.
 * Checked by the API on every save, and offered by the Access page (which
 * leaves out `emailed_code`: a person never stores one).
 */
export function testCredentialKindsFor(
  kind: BrandEntityKind,
): readonly TestCredential['kind'][] {
  if (kind === 'api') return ['api_key'];
  if (kind === 'web_app' || kind === 'sign_up')
    return ['login', 'emailed_code'];
  if (kind === 'mcp_server') return ['login', 'api_key'];
  return [];
}
