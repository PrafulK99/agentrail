import { z } from 'zod';

export const publicErrorResponseSchema = z
  .object({
    code: z.string().min(1),
    message: z.string().min(1),
    requestId: z.string().min(1),
  })
  .strict()
  .meta({ id: 'PublicErrorResponse' });

export type PublicErrorResponse = z.infer<typeof publicErrorResponseSchema>;
