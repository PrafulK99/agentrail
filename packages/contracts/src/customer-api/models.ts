import { z } from 'zod';

import { canonicalUuidSchema } from '../auth-tenancy/common.js';

const customerStarterRepositoryStateSchema = z.enum([
  'ready',
  'preparing',
  'failed',
]);

/** One runnable agent-model pair offered in the Agentrail customer API. */
export const customerAgentModelSchema = z
  .strictObject({
    id: canonicalUuidSchema.describe(
      'Unique identifier for this harness + model pair. Pass this in agentModelIds when creating scenarios or launching executions.',
    ),
    agent: z
      .string()
      .describe(
        'Agent harness slug (e.g. "claude-code", "codex", "opencode").',
      ),
    agentDisplayName: z
      .string()
      .describe('Human-readable harness name (e.g. "Claude Code", "Codex").'),
    provider: z
      .string()
      .describe(
        'Underlying model provider slug (e.g. "anthropic", "openai", "google").',
      ),
    model: z
      .string()
      .describe('Model identifier within the provider (e.g. "gpt-6.2-sol").'),
    modelDisplayName: z.string().describe('Human-readable model name.'),
    isDefault: z
      .boolean()
      .describe('Whether this pair is included in Agentrail defaults.'),
  })
  .meta({ id: 'CustomerAgentModel' });

/** One agent harness with all models currently available to run on it. */
export const customerHarnessSchema = z
  .strictObject({
    name: z
      .string()
      .describe(
        'Agent harness slug (e.g. "claude-code", "codex", "opencode").',
      ),
    displayName: z.string().describe('Human-readable harness name.'),
    models: z.array(
      z.strictObject({
        id: canonicalUuidSchema.describe(
          'Unique agentModelId for this harness + model pair.',
        ),
        provider: z.string().describe('Model provider slug.'),
        model: z.string().describe('Model identifier.'),
        displayName: z.string().describe('Human-readable model name.'),
        isDefault: z.boolean(),
      }),
    ),
  })
  .meta({ id: 'CustomerHarness' });

/** Available agent harnesses and runnable models in Agentrail, grouped by harness. */
export const customerModelsListResponseSchema = z
  .strictObject({
    harnesses: z.array(customerHarnessSchema),
  })
  .meta({ id: 'CustomerModelsListResponse' });

/** One starter repository a simulation run can start in. */
export const customerStarterRepositorySchema = z
  .strictObject({
    id: canonicalUuidSchema.describe(
      'Starter repository UUID (select one with state "ready"). For standalone scenarios, set `starterRepository` to this UUID, `"auto"`, or `"empty"`. For workflows, set `starterRepositoryId` to this UUID or `null` for an empty directory.',
    ),
    displayName: z.string().describe('Human-readable starter repository name.'),
    url: z.string().describe('Public repository URL.'),
    ref: z.string().describe('Git branch or ref pinned for this starter.'),
    frameworks: z.array(z.string()),
    tags: z.array(z.string()),
    isDefault: z.boolean(),
    state: customerStarterRepositoryStateSchema.describe(
      '"ready" when prepared and runnable; "preparing" or "failed" otherwise.',
    ),
  })
  .meta({ id: 'CustomerStarterRepository' });

export const customerStarterRepositoryListResponseSchema = z
  .strictObject({
    items: z.array(customerStarterRepositorySchema),
  })
  .meta({ id: 'CustomerStarterRepositoryListResponse' });

export type CustomerAgentModel = z.infer<typeof customerAgentModelSchema>;
export type CustomerHarness = z.infer<typeof customerHarnessSchema>;
export type CustomerModelsListResponse = z.infer<
  typeof customerModelsListResponseSchema
>;
export type CustomerStarterRepository = z.infer<
  typeof customerStarterRepositorySchema
>;
export type CustomerStarterRepositoryListResponse = z.infer<
  typeof customerStarterRepositoryListResponseSchema
>;
