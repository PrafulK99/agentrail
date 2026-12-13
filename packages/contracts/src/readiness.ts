import { z } from 'zod';

export const readinessAvailableResponseSchema = z
  .object({ status: z.literal('ready') })
  .strict()
  .meta({ id: 'ReadinessAvailableResponse' });

export const readinessUnavailableResponseSchema = z
  .object({ status: z.literal('unavailable') })
  .strict()
  .meta({ id: 'ReadinessUnavailableResponse' });

export type ReadinessAvailableResponse = z.infer<
  typeof readinessAvailableResponseSchema
>;
export type ReadinessUnavailableResponse = z.infer<
  typeof readinessUnavailableResponseSchema
>;
