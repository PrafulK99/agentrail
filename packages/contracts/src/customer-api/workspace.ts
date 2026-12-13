import { z } from 'zod';

import {
  canonicalDateTimeSchema,
  canonicalUuidSchema,
} from '../auth-tenancy/common.js';
import { simulationSurfaceSchema } from '../simulations/closed-values.js';

const quotaCountSchema = z.number().int().nonnegative();

/** A topic used to group scenarios in an Agentrail workspace. */
export const customerTopicSchema = z
  .strictObject({
    id: canonicalUuidSchema,
    name: z.string(),
    description: z.string().nullable(),
  })
  .meta({ id: 'CustomerTopic' });

/** Request body for creating a topic via the Agentrail customer API. */
export const customerTopicCreateRequestSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(500).nullable().optional(),
  })
  .meta({ id: 'CustomerTopicCreateRequest' });

/**
 * Summary of the workspace bound to the caller's API key, including its
 * products, competitors, topics, available agent models, and execution quota.
 */
export const customerWorkspaceResponseSchema = z
  .strictObject({
    workspace: z.strictObject({
      id: canonicalUuidSchema,
      name: z.string(),
      websiteUrl: z.string(),
    }),
    products: z.array(
      z.strictObject({
        key: z.string(),
        name: z.string(),
        surfaces: z.array(simulationSurfaceSchema),
        isDefault: z
          .boolean()
          .describe(
            'True for the workspace primary product used when productKey is omitted.',
          ),
      }),
    ),
    competitors: z.array(
      z.strictObject({
        key: z.string(),
        name: z.string(),
      }),
    ),
    topics: z.array(customerTopicSchema),
    agentModels: z.array(
      z.strictObject({
        id: canonicalUuidSchema,
        agent: z.string(),
        model: z.string(),
      }),
    ),
    quota: z.strictObject({
      used: quotaCountSchema,
      /** Null when the organization's plan has no monthly limit. */
      limit: quotaCountSchema.nullable(),
      resetsAt: canonicalDateTimeSchema,
    }),
  })
  .meta({ id: 'CustomerWorkspaceResponse' });

export type CustomerTopic = z.infer<typeof customerTopicSchema>;
export type CustomerTopicCreateRequest = z.infer<
  typeof customerTopicCreateRequestSchema
>;
export type CustomerWorkspaceResponse = z.infer<
  typeof customerWorkspaceResponseSchema
>;
