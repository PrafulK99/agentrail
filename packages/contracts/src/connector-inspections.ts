import { z } from 'zod';

import {
  canonicalDateTimeSchema,
  canonicalUuidSchema,
  paginatedResponseSchema,
} from './auth-tenancy/common.js';
import { pluginPlatformSchema } from './plugin-performance.js';
import { SIMULATION_INSPECTION_OUTCOMES } from './simulations/inspections.js';

/**
 * A plugin's submission check: its MCP server signed in to with a saved test account and
 * read on a runner, then scored against ChatGPT's or Claude's directory rules.
 */

export const CONNECTOR_INSPECTION_STATES = [
  'queued',
  'running',
  'finished',
  'could_not_run',
] as const;
export const connectorInspectionStateSchema = z.enum(
  CONNECTOR_INSPECTION_STATES,
);
export type ConnectorInspectionState = z.infer<
  typeof connectorInspectionStateSchema
>;

/**
 * How a check ended: the runner's own outcomes, and the three that end one
 * without a runner's report — nobody took it, its runner went silent, or its
 * test account could not be read.
 */
export const CONNECTOR_INSPECTION_OUTCOMES = [
  ...SIMULATION_INSPECTION_OUTCOMES,
  'unclaimed',
  'runner_silent',
  'credential_unavailable',
] as const;
export const connectorInspectionOutcomeSchema = z.enum(
  CONNECTOR_INSPECTION_OUTCOMES,
);
export type ConnectorInspectionOutcome = z.infer<
  typeof connectorInspectionOutcomeSchema
>;

export const CONNECTOR_CHECK_STATES = [
  'passed',
  'failed',
  'warning',
  'couldnt_check',
] as const;
export const connectorCheckStateSchema = z.enum(CONNECTOR_CHECK_STATES);
export type ConnectorCheckState = z.infer<typeof connectorCheckStateSchema>;

/**
 * What part of the server a rule is about, which the plugin page groups
 * results by: the server itself, its tools, its sign-in, or the listing's
 * pages and domain.
 */
export const CONNECTOR_CHECK_AREAS = [
  'server',
  'tools',
  'sign_in',
  'listing',
] as const;
export const connectorCheckAreaSchema = z.enum(CONNECTOR_CHECK_AREAS);
export type ConnectorCheckArea = z.infer<typeof connectorCheckAreaSchema>;

/** One rule's result as a check stores it: where it comes from and how to fix a miss. */
export const connectorCheckRuleResultSchema = z
  .object({
    id: z.string().min(1),
    title: z.string().min(1),
    state: connectorCheckStateSchema,
    platforms: z.array(pluginPlatformSchema).min(1),
    sourceUrl: z.url({ protocol: /^https$/ }),
    detail: z.string().min(1),
    fix: z.string().min(1).nullable(),
  })
  .strict();
export type ConnectorCheckRuleResult = z.infer<
  typeof connectorCheckRuleResultSchema
>;

/** One rule's result as read, with its rule's area from the rule list. */
export const connectorCheckResultSchema = connectorCheckRuleResultSchema
  .extend({ area: connectorCheckAreaSchema })
  .strict()
  .meta({ id: 'ConnectorCheckResult' });
export type ConnectorCheckResult = z.infer<typeof connectorCheckResultSchema>;

export const connectorInspectionSchema = z
  .object({
    id: canonicalUuidSchema,
    pluginId: canonicalUuidSchema,
    platform: pluginPlatformSchema,
    state: connectorInspectionStateSchema,
    outcome: connectorInspectionOutcomeSchema.nullable(),
    /** Null until a runner reports, and for a check that ended without one. */
    results: z.array(connectorCheckResultSchema).nullable(),
    finishedAt: canonicalDateTimeSchema.nullable(),
  })
  .strict()
  .meta({ id: 'ConnectorInspection' });
export type ConnectorInspection = z.infer<typeof connectorInspectionSchema>;

export const connectorInspectionListSchema = paginatedResponseSchema(
  connectorInspectionSchema,
  'ConnectorInspectionList',
);

export const connectorInspectionParamsSchema = z.strictObject({
  workspaceId: canonicalUuidSchema,
  pluginId: canonicalUuidSchema,
  inspectionId: canonicalUuidSchema,
});

/** The Brand Vault MCP server a plugin is checked as; null unlinks it. */
export const pluginMcpSurfacePutSchema = z.strictObject({
  surfaceId: canonicalUuidSchema.nullable(),
});
export type PluginMcpSurfacePut = z.infer<typeof pluginMcpSurfacePutSchema>;
