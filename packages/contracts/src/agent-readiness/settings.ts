import { z } from 'zod';
import { hasAgentReadinessCredentialQuery } from '@agentrail/readiness-contracts';

import { canonicalUuidSchema } from '../auth-tenancy/common.js';

/** The URLs an admin adds beside the workspace's website. */
export const AGENT_READINESS_URL_KINDS = ['docs', 'app'] as const;

/**
 * How many documentation and application URLs a workspace may add, together.
 * A product decision (2026-10-05), not a measured limit.
 */
export const AGENT_READINESS_URL_LIMIT = 20;

/**
 * A URL a scan may be given: public HTTP(S), with nothing in it that a scan
 * would carry to the site as a credential, and no fragment, which no request
 * sends. Whether two URLs are the same is decided on `new URL(url).href`.
 */
export const agentReadinessUrlSchema = z
  // A value that is not a URL stops here: the checks below parse it.
  .url({ protocol: /^https?$/, abort: true })
  // Measured as stored: `href` percent-encodes what the input spelled out,
  // so a short URL with non-ASCII characters can be several times longer.
  .refine(
    (value) => new URL(value).href.length <= 2_048,
    'A URL must be at most 2048 characters as a scan fetches it',
  )
  .refine((value) => {
    const url = new URL(value);
    return url.username === '' && url.password === '';
  }, 'A URL must not carry a user name or password')
  .refine((value) => !value.includes('#'), 'A URL must not carry a #fragment')
  .refine(
    (value) => !hasAgentReadinessCredentialQuery(new URL(value)),
    'A URL must not carry a credential in its query',
  );

export const agentReadinessUrlKindSchema = z.enum(AGENT_READINESS_URL_KINDS);

export const agentReadinessSettingsRequestSchema = z
  .object({
    enabled: z.boolean(),
    /** Days between scheduled scans. The column's own range is the only upper bound. */
    intervalDays: z.number().int().min(1).max(2_147_483_647),
    urls: z
      .array(
        z
          .object({
            kind: agentReadinessUrlKindSchema,
            url: agentReadinessUrlSchema,
          })
          .strict(),
      )
      .max(AGENT_READINESS_URL_LIMIT),
  })
  .strict()
  .meta({ id: 'AgentReadinessSettingsRequest' });

/**
 * What a workspace scans. With nothing saved this is the default: on, every
 * seven days, the website only.
 */
export const agentReadinessSettingsSchema = z
  .object({
    enabled: z.boolean(),
    intervalDays: z.number().int().min(1),
    /** The workspace's own website; it is not entered again here. */
    websiteUrl: z.string().min(1),
    urls: z.array(
      z
        .object({
          id: canonicalUuidSchema,
          kind: agentReadinessUrlKindSchema,
          url: z.url({ protocol: /^https?$/ }),
        })
        .strict(),
    ),
  })
  .strict()
  .meta({ id: 'AgentReadinessSettings' });

export type AgentReadinessUrlKind = z.infer<typeof agentReadinessUrlKindSchema>;
export type AgentReadinessSettingsRequest = z.infer<
  typeof agentReadinessSettingsRequestSchema
>;
export type AgentReadinessSettings = z.infer<
  typeof agentReadinessSettingsSchema
>;
