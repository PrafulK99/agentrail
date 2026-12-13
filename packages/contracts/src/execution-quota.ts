import { z } from 'zod';

import { organizationPlanTierSchema } from './auth-tenancy/closed-values.js';
import { canonicalDateTimeSchema } from './auth-tenancy/common.js';

const count = z.number().int().nonnegative();

export const executionQuotaSchema = z
  .object({
    tier: organizationPlanTierSchema,
    used: count,
    limit: count.nullable(),
    remaining: count.nullable(),
    resetsAt: canonicalDateTimeSchema,
    bookingUrl: z.string().url().nullable(),
    isCapped: z.boolean(),
  })
  .strict()
  .meta({ id: 'ExecutionQuota' });

export type ExecutionQuota = z.infer<typeof executionQuotaSchema>;
