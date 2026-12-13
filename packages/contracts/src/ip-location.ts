import { z } from 'zod';
import { canonicalDateTimeSchema } from './auth-tenancy/common.js';

/** Captured network location, not the verified location of a person. */
export const journeyIpLocationSchema = z
  .object({
    country: z
      .string()
      .regex(/^[A-Z]{2}$/)
      .nullable(),
    region: z.string().min(1).max(128).nullable(),
    city: z.string().min(1).max(128).nullable(),
    source: z.enum(['dbip', 'cloudflare', 'vercel', 'source']),
    observedAt: canonicalDateTimeSchema,
  })
  .strict();
export type JourneyIpLocation = z.infer<typeof journeyIpLocationSchema>;
