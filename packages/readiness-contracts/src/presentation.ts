import { z } from 'zod';
import { agentReadinessSurfaceSchema } from './surfaces.js';
import { AGENT_READINESS_OBSERVATION_STATES } from './observations.js';
const id = z.string().min(1).max(8192);
const time = z.iso.datetime({ offset: true });
const count = z.number().int().nonnegative();
const url = z.url({ protocol: /^https?$/ }).max(2048);
export const readinessResourceSchema = z
  .object({
    id,
    url: url.nullable(),
    surfaceIds: z.array(id).readonly(),
    capture: z.enum(['observed', 'unobserved']),
  })
  .strict();
export const readinessRelationshipSchema = z
  .object({
    id,
    sourceResourceId: id,
    targetResourceId: id,
    relation: z.enum(['link', 'sitemap', 'reference']),
    evidenceIds: z.array(id).min(1).readonly(),
  })
  .strict();
/**
 * A scan's pages and what links them, for the resource map and to address
 * each finding by URL.
 */
export const readinessResourcesSchema = z
  .object({
    targets: z.array(agentReadinessSurfaceSchema).readonly(),
    observations: z
      .array(
        z
          .object({
            evidenceId: id,
            resourceId: id,
            surfaceIds: z.array(id).readonly(),
            sourceUrl: url.nullable(),
            capturedAt: time,
            state: z.enum(AGENT_READINESS_OBSERVATION_STATES),
            reasonCode: id.nullable(),
          })
          .strict(),
      )
      .readonly(),
    resources: z.array(readinessResourceSchema).readonly(),
    relationships: z.array(readinessRelationshipSchema).readonly(),
    graphComplete: z.boolean(),
    captureInterval: z
      .object({ from: time.nullable(), to: time.nullable() })
      .strict(),
    pageCoverage: z
      .object({
        captured: count,
        complete: count,
        incomplete: count,
        rendered: count,
        wholeSiteTotal: z.null(),
      })
      .strict(),
  })
  .strict();
export type ReadinessResources = z.infer<typeof readinessResourcesSchema>;
export type ReadinessResource = z.infer<typeof readinessResourceSchema>;
export type ReadinessRelationship = z.infer<typeof readinessRelationshipSchema>;
