import { z } from 'zod';

export const tourProgressParamsSchema = z
  .object({
    tourId: z
      .string()
      .max(64)
      .regex(/^[a-z0-9_]+$/),
  })
  .strict();

export const USER_TOUR_STATUSES = [
  'in_progress',
  'completed',
  'skipped',
] as const;

export const tourProgressPatchSchema = z
  .object({
    status: z.enum(USER_TOUR_STATUSES),
    lastStepId: z.string().min(1).max(64).nullable().optional(),
  })
  .strict();

export const tourProgressSchema = tourProgressPatchSchema
  .extend({
    tourId: tourProgressParamsSchema.shape.tourId,
    lastStepId: tourProgressPatchSchema.shape.lastStepId.unwrap(),
  })
  .meta({ id: 'TourProgress' });

export const tourProgressListSchema = z
  .object({
    tours: z.array(tourProgressSchema),
  })
  .strict()
  .meta({ id: 'TourProgressList' });

export type TourProgress = z.infer<typeof tourProgressSchema>;
export type TourProgressPatch = z.infer<typeof tourProgressPatchSchema>;

export const productTourSampleIdPrefix = 'b8520c51-f9e8-47a0-ab55-';
