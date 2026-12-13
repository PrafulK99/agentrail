import { z } from 'zod';

import { simulationCadenceSchema } from './closed-values.js';

/**
 * How many runs each prompt gets on each of its agent/models in a period: a
 * whole number, one or more. The upper bound is only what the column holds.
 */
const samplesSchema = z.number().int().min(1).max(2_147_483_647);

/**
 * How a workspace's prompts run on the schedule. A workspace nobody has set
 * up reads as the defaults.
 */
export const simulationSettingsResponseSchema = z
  .object({
    samples: samplesSchema,
    cadence: simulationCadenceSchema,
  })
  .strict()
  .meta({ id: 'SimulationSettings' });

/** The fields to change; at least one. */
export const simulationSettingsUpdateRequestSchema = z
  .object({
    samples: samplesSchema.optional(),
    cadence: simulationCadenceSchema.optional(),
  })
  .strict()
  .refine((body) => body.samples !== undefined || body.cadence !== undefined, {
    error: 'Provide samples, cadence, or both',
  })
  .meta({ id: 'SimulationSettingsUpdateRequest' });

export type SimulationSettingsResponse = z.infer<
  typeof simulationSettingsResponseSchema
>;
export type SimulationSettingsUpdateRequest = z.infer<
  typeof simulationSettingsUpdateRequestSchema
>;
