import { z } from 'zod';
import {
  canonicalDateTimeSchema,
  canonicalUuidSchema,
  paginationQuerySchema,
  paginatedResponseSchema,
} from './auth-tenancy/common.js';

export const ATTEMPT_PRODUCER_ROLES = [
  'start',
  'progress',
  'terminal',
] as const;
export const attemptProducerRoleSchema = z.enum(ATTEMPT_PRODUCER_ROLES);
export type AttemptProducerRole = z.infer<typeof attemptProducerRoleSchema>;
const name = z.string().trim().min(1).max(120);
const eventName = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[a-zA-Z][a-zA-Z0-9_.:-]*$/u);
export const MAX_ATTEMPT_PRODUCERS = 50;
const producer = z.strictObject({
  sourceId: canonicalUuidSchema,
  roles: z.array(attemptProducerRoleSchema).min(1).max(3),
});
export const attemptNamespaceProducersSchema = z
  .strictObject({
    producers: z.array(producer).min(1).max(MAX_ATTEMPT_PRODUCERS),
  })
  .superRefine((value, ctx) => {
    if (
      new Set(value.producers.map((p) => p.sourceId)).size !==
      value.producers.length
    )
      ctx.addIssue({
        code: 'custom',
        path: ['producers'],
        message: 'Choose each source once.',
      });
    value.producers.forEach((p, i) => {
      if (new Set(p.roles).size !== p.roles.length)
        ctx.addIssue({
          code: 'custom',
          path: ['producers', i, 'roles'],
          message: 'Choose each permission once.',
        });
    });
  });
export const attemptNamespaceCreateSchema =
  attemptNamespaceProducersSchema.safeExtend({ name });
export const attemptNamespaceParamsSchema = z.strictObject({
  workspaceId: canonicalUuidSchema,
  namespaceId: canonicalUuidSchema,
});
export type AttemptNamespaceProducers = z.infer<
  typeof attemptNamespaceProducersSchema
>;
export const attemptNamespaceSchema = z.strictObject({
  id: canonicalUuidSchema,
  name,
  producers: z.array(producer),
});
export const attemptNamespaceListSchema = paginatedResponseSchema(
  attemptNamespaceSchema,
  'AttemptNamespaceList',
);
export type AttemptNamespaceCreate = z.infer<
  typeof attemptNamespaceCreateSchema
>;
export type AttemptNamespace = z.infer<typeof attemptNamespaceSchema>;

// Explicit business-event names; no expressions, raw arguments or inferred success.
const eventRule = z.strictObject({ eventName });
export const workflowTrackingRulesSchema = z
  .strictObject({
    start: eventRule,
    progress: z
      .array(eventRule.extend({ stepKey: z.string().min(1).max(120) }))
      .max(100),
    success: eventRule,
    failure: eventRule.nullable(),
  })
  .superRefine((rules, ctx) => {
    const names = [
      rules.start.eventName,
      ...rules.progress.map((r) => r.eventName),
      rules.success.eventName,
      ...(rules.failure ? [rules.failure.eventName] : []),
    ];
    if (new Set(names).size !== names.length)
      ctx.addIssue({
        code: 'custom',
        message: 'Use a different event for each milestone.',
      });
    if (
      new Set(rules.progress.map((r) => r.stepKey)).size !==
      rules.progress.length
    )
      ctx.addIssue({
        code: 'custom',
        path: ['progress'],
        message: 'Configure each step once.',
      });
  });
const configuration = {
  workflowVersionId: canonicalUuidSchema,
  namespaceId: canonicalUuidSchema,
  observationSeconds: z.number().int().min(1).max(2_592_000),
  correctionSeconds: z.number().int().min(0).max(2_592_000),
  rules: workflowTrackingRulesSchema,
};
export const workflowTrackingWriteSchema = z
  .strictObject({
    ...configuration,
    baseVersionId: canonicalUuidSchema.nullable(),
  })
  .refine((v) => v.observationSeconds + v.correctionSeconds <= 2_592_000, {
    path: ['correctionSeconds'],
    message: 'Observation and correction together must fit within 30 days.',
  });
export const workflowTrackingVersionSchema = z.strictObject({
  ...configuration,
  id: canonicalUuidSchema,
  version: z.number().int().positive(),
  effectiveAt: z.iso.datetime(),
});
export const workflowTrackingSchema = z.strictObject({
  current: workflowTrackingVersionSchema.nullable(),
  // Most recent 20 configurations. Attempts always retain their pinned version.
  versions: z.array(workflowTrackingVersionSchema).max(20),
});
export type WorkflowTrackingWrite = z.infer<typeof workflowTrackingWriteSchema>;
export type WorkflowTrackingRules = z.infer<typeof workflowTrackingRulesSchema>;
export type WorkflowTrackingVersion = z.infer<
  typeof workflowTrackingVersionSchema
>;
export type WorkflowTracking = z.infer<typeof workflowTrackingSchema>;

export const PLUGIN_ENVIRONMENTS = ['production', 'test'] as const;
export const pluginEnvironmentSchema = z.enum(PLUGIN_ENVIRONMENTS);
export type PluginEnvironment = z.infer<typeof pluginEnvironmentSchema>;
export const PLUGIN_PLATFORMS = ['chatgpt', 'claude'] as const;
export const pluginPlatformSchema = z.enum(PLUGIN_PLATFORMS);
export type PluginPlatform = z.infer<typeof pluginPlatformSchema>;
const invocation = z.strictObject({
  bindingId: canonicalUuidSchema,
  invocationId: z.string().min(1).max(256),
});
// A missing operation reference retains the invocation without verified workflow credit.
const operationEvidence = {
  namespaceId: canonicalUuidSchema,
  operationHash: z.string().regex(/^[0-9a-f]{64}$/u),
  environment: pluginEnvironmentSchema,
  role: attemptProducerRoleSchema,
};
export const performanceEvidenceSchema = z.union([
  z.strictObject({
    ...operationEvidence,
    eventName,
    plugin: invocation.nullable(),
  }),
  z.strictObject({
    ...operationEvidence,
    eventName: z.null(),
    plugin: invocation,
  }),
  z.strictObject({
    namespaceId: z.null(),
    operationHash: z.null(),
    environment: pluginEnvironmentSchema,
    role: z.null(),
    eventName: z.null(),
    plugin: invocation,
  }),
]);
export type PerformanceEvidence = z.infer<typeof performanceEvidenceSchema>;
export const pluginCreateSchema = z.strictObject({
  name,
  platform: pluginPlatformSchema,
});
export const pluginSchema = pluginCreateSchema.extend({
  id: canonicalUuidSchema,
});
export const pluginListSchema = paginatedResponseSchema(
  pluginSchema.extend({
    serverUrl: z.string().nullable(),
    updatedAt: canonicalDateTimeSchema,
  }),
  'PluginList',
);
export const pluginParamsSchema = z.strictObject({
  workspaceId: canonicalUuidSchema,
  pluginId: canonicalUuidSchema,
});
const release = z.strictObject({
  label: name,
  artifactSha256: z.string().regex(/^[0-9a-f]{64}$/u),
});
export const pluginBindingCreateSchema = z.strictObject({
  sourceId: canonicalUuidSchema,
  environment: pluginEnvironmentSchema,
  deploymentRef: z.string().trim().min(1).max(256),
  serverUrl: z.url({ protocol: /^https?$/ }),
  release: release.nullable(),
});
export const pluginBindingSchema = pluginBindingCreateSchema.extend({
  id: canonicalUuidSchema,
  pluginId: canonicalUuidSchema,
  release: release.extend({ id: canonicalUuidSchema }).nullable(),
});
/**
 * The Brand Vault MCP server a plugin's submission check signs in to: the one
 * chosen on the plugin page (`linked`), or the one whose address is the latest
 * deployment's server URL. `credential` is the kind of test account saved for
 * it, never its value.
 */
export const pluginMcpSurfaceSchema = z.strictObject({
  id: canonicalUuidSchema,
  url: z.string(),
  linked: z.boolean(),
  credential: z.enum(['api_key', 'login']).nullable(),
});
/**
 * Opt in to a plugin's MCP server (`mcpSurface`); older strict readers
 * receive their original shape, and a reader of an older API gets none.
 */
export const PLUGIN_MCP_SURFACE_HEADER = 'x-argus-plugin-mcp-surface';
export const pluginReadHeadersSchema = z
  .object({ [PLUGIN_MCP_SURFACE_HEADER]: z.literal('true').optional() })
  .loose();
export const pluginDetailSchema = pluginSchema.extend({
  bindings: z.array(pluginBindingSchema).max(100),
  mcpSurface: pluginMcpSurfaceSchema.nullable().optional(),
});
export type PluginMcpSurface = z.infer<typeof pluginMcpSurfaceSchema>;
export type PluginDetail = z.infer<typeof pluginDetailSchema>;
export type PluginCreate = z.infer<typeof pluginCreateSchema>;
export type PluginBindingCreate = z.infer<typeof pluginBindingCreateSchema>;
export type PluginBinding = z.infer<typeof pluginBindingSchema>;

export const WORKFLOW_ATTEMPT_STATES = [
  'pending',
  'completed',
  'failed',
  'unknown',
] as const;
export const WORKFLOW_ATTEMPT_DIAGNOSTICS = [
  'conflicting_terminal',
  'late_evidence',
  'late_start',
] as const;
export const PLUGIN_PERFORMANCE_RUN_STATES = ['projected', 'limited'] as const;
export const performanceWindowQuerySchema = paginationQuerySchema.extend({
  environment: pluginEnvironmentSchema.default('production'),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
});
export const workflowPerformanceQuerySchema =
  performanceWindowQuerySchema.extend({
    trackingVersionId: canonicalUuidSchema.optional(),
  });
export const workflowAttemptParamsSchema = z.strictObject({
  workspaceId: canonicalUuidSchema,
  attemptId: canonicalUuidSchema,
});
export const performanceFreshnessSchema = z.strictObject({
  pendingEvents: z.number().int().nonnegative(),
  overdueAttempts: z.number().int().nonnegative(),
  oldestPendingAt: z.iso.datetime().nullable(),
  projectedAt: z.iso.datetime().nullable(),
  runId: canonicalUuidSchema.nullable(),
  runState: z.enum(PLUGIN_PERFORMANCE_RUN_STATES).nullable(),
  stale: z.boolean(),
});
export const workflowAttemptSchema = z.strictObject({
  id: canonicalUuidSchema,
  workflowId: canonicalUuidSchema,
  workflowTitle: z.string(),
  trackingVersionId: canonicalUuidSchema,
  trackingVersion: z.number().int().positive(),
  environment: pluginEnvironmentSchema,
  state: z.enum(WORKFLOW_ATTEMPT_STATES),
  diagnostic: z.enum(WORKFLOW_ATTEMPT_DIAGNOSTICS).nullable(),
  startedAt: z.iso.datetime(),
  observationEndsAt: z.iso.datetime(),
  correctionEndsAt: z.iso.datetime(),
  completedAt: z.iso.datetime().nullable(),
  completedWithinWindow: z.boolean(),
  durationMs: z.number().nonnegative().nullable(),
  projectionRunId: canonicalUuidSchema,
});
export const workflowAttemptListSchema = paginatedResponseSchema(
  workflowAttemptSchema,
  'WorkflowAttemptList',
);
const performanceWindowSchema = z.strictObject({
  from: z.iso.datetime(),
  to: z.iso.datetime(),
});
export const workflowPerformanceSchema = z.strictObject({
  tracking: workflowTrackingVersionSchema.nullable(),
  environment: pluginEnvironmentSchema,
  window: performanceWindowSchema,
  status: z.enum(['not_configured', 'no_attempts', 'observed']),
  freshness: performanceFreshnessSchema,
  counts: z.strictObject({
    starts: z.number().int().nonnegative(),
    mature: z.number().int().nonnegative(),
    pending: z.number().int().nonnegative(),
    completedWithinWindow: z.number().int().nonnegative(),
    completedEventually: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    unknown: z.number().int().nonnegative(),
  }),
  completionRate: z.number().min(0).max(1).nullable(),
  attempts: workflowAttemptListSchema,
});
export const pluginPerformanceSchema = z.strictObject({
  pluginId: canonicalUuidSchema,
  environment: pluginEnvironmentSchema,
  window: performanceWindowSchema,
  freshness: performanceFreshnessSchema,
  attempts: workflowAttemptListSchema,
  unassignedInvocations: z.number().int().nonnegative(),
});
export const attemptEvidenceSchema = z.strictObject({
  eventId: z.string(),
  eventName: z.string().nullable(),
  sourceId: canonicalUuidSchema,
  occurredAt: z.iso.datetime(),
  receivedAt: z.iso.datetime(),
  durationMs: z.number().nullable(),
  included: z.boolean(),
  milestone: z.string().nullable(),
  journey: z
    .strictObject({
      id: z.string(),
      state: z.enum(['proven', 'inferred', 'ambiguous']),
      runId: canonicalUuidSchema,
    })
    .nullable(),
  plugin: z
    .strictObject({
      id: canonicalUuidSchema,
      name: z.string(),
      platform: pluginPlatformSchema,
      bindingId: canonicalUuidSchema,
      deploymentRef: z.string(),
      invocationId: z.string(),
      release: release.extend({ id: canonicalUuidSchema }).nullable(),
    })
    .nullable(),
});
export const workflowAttemptDetailSchema = z.strictObject({
  attempt: workflowAttemptSchema,
  tracking: workflowTrackingVersionSchema,
  freshness: performanceFreshnessSchema,
  evidence: paginatedResponseSchema(
    attemptEvidenceSchema,
    'AttemptEvidenceList',
  ),
});
export type WorkflowPerformanceQuery = z.infer<
  typeof workflowPerformanceQuerySchema
>;
export type PerformanceWindowQuery = z.infer<
  typeof performanceWindowQuerySchema
>;
export type WorkflowPerformance = z.infer<typeof workflowPerformanceSchema>;
export type PluginPerformance = z.infer<typeof pluginPerformanceSchema>;
export type WorkflowAttempt = z.infer<typeof workflowAttemptSchema>;
export type WorkflowAttemptDetail = z.infer<typeof workflowAttemptDetailSchema>;
export type PerformanceFreshness = z.infer<typeof performanceFreshnessSchema>;
