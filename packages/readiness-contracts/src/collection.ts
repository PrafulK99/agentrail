import { z } from 'zod';

import { agentReadinessSurfaceSchema } from './surfaces.js';

/**
 * What the readiness collector container reads and writes about one scan:
 * its input, the stage line it prints as each reading step begins, and how
 * far it got. The worker, the control plane and the evaluator parse the same
 * shapes; the claim and report exchange around them is the hosted control
 * plane's own contract.
 */

const time = z.iso.datetime({ offset: true });

/** What the worker hands the collector container in `/input/scan.json`. */
export const agentReadinessCollectorInputSchema = z
  .object({
    scanId: z.uuid(),
    surfaces: z.array(agentReadinessSurfaceSchema).min(1),
    referenceTime: time,
    /** When the collector stops collecting and writes what it has. */
    deadlineAt: time,
    pageConcurrency: z.number().int().positive(),
  })
  .strict();

/** How far a collector got: it covered its scope, ran out of budget, or was asked to stop. */
export const AGENT_READINESS_COVERAGES = [
  'done',
  'budget_ran_out',
  'stopped',
] as const;

/**
 * How far a collector got, written to `/output/coverage.json` when it ends by
 * itself: it covered its scope, its budget ran out, or it was asked to stop. A
 * collector that never wrote it did not end by itself.
 */
export const agentReadinessCollectorCoverageSchema = z
  .object({
    coverage: z.enum(AGENT_READINESS_COVERAGES),
    collectionVersion: z.string().min(1),
    chromeVersion: z.string().min(1).nullable(),
  })
  .strict();

/**
 * The parts of a read, in the order the collector begins them: robots.txt,
 * the homepage (plain and in Chrome), sitemap.xml and llms.txt, the homepage
 * as each agent, the MCP handshakes, DNS-AID, the root files agents read, the
 * metadata crawl, the probes, then every other page.
 */
export const AGENT_READINESS_READING_STEPS = [
  'robots',
  'homepage',
  'indexes',
  'agent_views',
  'mcp',
  'dns',
  'agent_files',
  'api_descriptions',
  'probes',
  'pages',
] as const;

export const agentReadinessReadingStepSchema = z.enum(
  AGENT_READINESS_READING_STEPS,
);

/** The line the collector prints to stdout as each reading step begins. */
export const agentReadinessCollectorStageSchema = z
  .object({ stage: agentReadinessReadingStepSchema })
  .strict();

export type AgentReadinessCollectorInput = z.infer<
  typeof agentReadinessCollectorInputSchema
>;
export type AgentReadinessCollectorCoverage = z.infer<
  typeof agentReadinessCollectorCoverageSchema
>;
export type AgentReadinessCoverage = (typeof AGENT_READINESS_COVERAGES)[number];
export type AgentReadinessReadingStep =
  (typeof AGENT_READINESS_READING_STEPS)[number];
export type AgentReadinessCollectorStage = z.infer<
  typeof agentReadinessCollectorStageSchema
>;
