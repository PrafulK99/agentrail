import { z } from 'zod';
import { canonicalUuidSchema } from './auth-tenancy/common.js';

function isPrivateOrReservedIpv4(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : -1));
  if (nums.some((n) => n < 0 || n > 255)) return false;
  const [a = -1, b = -1] = nums;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

function isPrivateOrReservedHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower === 'metadata.google.internal' ||
    lower === '::1' ||
    lower === '::' ||
    lower.startsWith('fe80:') ||
    lower.startsWith('fc') ||
    lower.startsWith('fd') ||
    lower.startsWith('::ffff:')
  ) {
    return true;
  }
  if (lower.includes(':')) {
    return true;
  }
  return isPrivateOrReservedIpv4(lower);
}

/**
 * Validates that a customer-supplied BYOK baseUrl points to an external HTTPS
 * endpoint and cannot target loopback, link-local metadata, or private hosts.
 */
export function isSafeByokBaseUrl(raw: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch (error: unknown) {
    if (!(error instanceof TypeError)) throw error;
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.username !== '' || parsed.password !== '') return false;
  if (parsed.hostname === '') return false;
  if (isPrivateOrReservedHost(parsed.hostname)) return false;
  return true;
}

const noCrLf = (value: string): boolean => !/[\r\n]/.test(value);

export const ORGANIZATION_BYOK_PROVIDERS = [
  'anthropic',
  'openai',
  'google',
  'xai',
  'deepseek',
  'meta',
  'cursor',
] as const;

export const organizationByokProviderSchema = z.enum(
  ORGANIZATION_BYOK_PROVIDERS,
);
export type OrganizationByokProvider = z.infer<
  typeof organizationByokProviderSchema
>;

export const organizationProviderCredentialParamsSchema = z
  .object({
    organizationId: canonicalUuidSchema,
    provider: organizationByokProviderSchema,
  })
  .strict();

export const organizationProviderCredentialUpsertRequestSchema = z
  .object({
    apiKey: z
      .string()
      .trim()
      .min(1)
      .max(2048)
      .refine(noCrLf, 'API keys cannot contain line breaks.'),
    baseUrl: z
      .string()
      .trim()
      .url()
      .max(512)
      .refine(
        isSafeByokBaseUrl,
        'Base URL must use HTTPS and point to a public host.',
      )
      .nullable()
      .optional(),
  })
  .strict();

export type OrganizationProviderCredentialUpsertRequest = z.infer<
  typeof organizationProviderCredentialUpsertRequestSchema
>;

export const organizationProviderCredentialSchema = z
  .object({
    id: canonicalUuidSchema,
    provider: organizationByokProviderSchema,
    baseUrl: z.string().nullable(),
    hasApiKey: z.literal(true),
  })
  .strict();

export type OrganizationProviderCredential = z.infer<
  typeof organizationProviderCredentialSchema
>;

export const organizationProviderCredentialListResponseSchema = z
  .object({
    items: z.array(organizationProviderCredentialSchema),
  })
  .strict();

export type OrganizationProviderCredentialListResponse = z.infer<
  typeof organizationProviderCredentialListResponseSchema
>;

export const organizationProviderCredentialDeleteResponseSchema = z
  .object({
    deletedProvider: organizationByokProviderSchema,
  })
  .strict();

export type OrganizationProviderCredentialDeleteResponse = z.infer<
  typeof organizationProviderCredentialDeleteResponseSchema
>;

/** Wire contract between the runner proxy and the control plane for a frozen BYOK credential. */
export const internalGatewayProviderCredentialResponseSchema = z.strictObject({
  source: z.literal('byok'),
  provider: organizationByokProviderSchema,
  apiKey: z.string().min(1),
  baseUrl: z.string().nullable(),
});

export type InternalGatewayProviderCredentialResponse = z.infer<
  typeof internalGatewayProviderCredentialResponseSchema
>;
