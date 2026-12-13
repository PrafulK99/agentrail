import { z } from 'zod';

/** Approximate public-IP location captured before the address is hashed. Never identity evidence. */
export const ipLocationSchema = z
  .object({
    country: z
      .string()
      .regex(/^[A-Z]{2}$/)
      .nullable(),
    region: z.string().min(1).max(128).nullable(),
    city: z.string().min(1).max(128).nullable(),
    source: z.enum(['dbip', 'cloudflare', 'vercel', 'source']),
    observedAt: z.iso.datetime({ offset: true }),
  })
  .strict();
export type IpLocation = z.infer<typeof ipLocationSchema>;
