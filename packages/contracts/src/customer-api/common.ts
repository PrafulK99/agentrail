import { z } from 'zod';

import { cursorSchema, idempotencyKeySchema } from '../auth-tenancy/common.js';

/** Shared cursor-pagination query fields for the Agentrail customer API. */
export const customerPaginationQueryShape = {
  cursor: cursorSchema
    .optional()
    .describe(
      'Opaque pagination cursor returned as nextCursor from the previous page.',
    ),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .default(50)
    .describe('Maximum number of items to return (1–100, default 50).'),
};

export const customerPaginationQuerySchema = z
  .strictObject(customerPaginationQueryShape)
  .meta({ id: 'CustomerPaginationQuery' });

export type CustomerPaginationQuery = z.infer<
  typeof customerPaginationQuerySchema
>;

/** One cursor-paginated page of items from the Agentrail customer API. */
export function customerPaginatedResponseSchema<Schema extends z.ZodType>(
  itemSchema: Schema,
  id: string,
) {
  return z
    .strictObject({
      items: z.array(itemSchema),
      nextCursor: cursorSchema.nullable(),
    })
    .meta({ id });
}

/** Optional idempotency header accepted by mutating customer API routes. */
export const customerIdempotencyHeadersSchema = z
  .object({
    'idempotency-key': idempotencyKeySchema
      .optional()
      .describe(
        'Optional idempotency key (up to 128 chars). Replays with the same key and body return the original response.',
      ),
  })
  .loose()
  .meta({ id: 'CustomerIdempotencyHeaders' });

export type CustomerIdempotencyHeaders = z.infer<
  typeof customerIdempotencyHeadersSchema
>;
