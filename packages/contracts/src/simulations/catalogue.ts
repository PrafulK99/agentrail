import { z } from 'zod';

import { canonicalUuidSchema } from '../auth-tenancy/common.js';

/**
 * One agent with one of the models it offers, as a picker shows it. `id` is
 * the pair's catalogue row, which is what a prompt links. The strings are the
 * catalogue's current ones: a run freezes its own copy when it launches.
 */
export const simulationAgentModelSchema = z
  .object({
    id: canonicalUuidSchema,
    agent: z.string().min(1).max(120),
    agentDisplayName: z.string().min(1).max(120),
    provider: z.string().min(1).max(120),
    model: z.string().min(1).max(255),
    modelDisplayName: z.string().min(1).max(120),
  })
  .strict()
  .meta({ id: 'SimulationAgentModel' });

/**
 * Every pair that can be launched now. The catalogue is a handful of rows.
 * `isDefault` marks the pairs a new prompt links when none are chosen.
 */
export const simulationAgentModelListResponseSchema = z
  .object({
    items: z.array(
      simulationAgentModelSchema.extend({ isDefault: z.boolean() }).strict(),
    ),
  })
  .strict()
  .meta({ id: 'SimulationAgentModelListResponse' });

/**
 * The agent/models a prompt runs with. Sending the list replaces the whole
 * set, as `tagIds` does; a pair named twice is refused rather than left to the
 * assignment table's key.
 */
export const agentModelIdsSchema = z
  .array(canonicalUuidSchema)
  .refine(
    (ids) => new Set(ids).size === ids.length,
    'Duplicate agent/model id',
  );

export type SimulationAgentModel = z.infer<typeof simulationAgentModelSchema>;
export type SimulationAgentModelListResponse = z.infer<
  typeof simulationAgentModelListResponseSchema
>;
