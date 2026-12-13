import { z } from 'zod';

import { canonicalUuidSchema } from './auth-tenancy/common.js';

/**
 * The Get started checklist: what a
 * workspace still has to install or connect after Setup, worked out on every
 * read from what the workspace already holds. Status only: no source's name,
 * key or secret, and no who or when.
 */

/** The steps, in the order the checklist shows them. */
export const GET_STARTED_STEPS = [
  'research',
  'github',
  'every_request',
  'browser_script',
  'servers',
  'sign_in',
  'mcp_calls',
  'readiness_scan',
  'feedback_setup',
  'test_report',
  'own_agent',
] as const;
export type GetStartedStepId = (typeof GET_STARTED_STEPS)[number];

/**
 * Whether a step applies to this product. `waiting_on_research` is a step
 * the Brand Vault decides, before research has published its first version,
 * when nothing installed already makes it apply.
 */
export const GET_STARTED_APPLIES = [
  'yes',
  'no',
  'waiting_on_research',
] as const;

/**
 * Where a step that applies stands: `done` when its evidence exists,
 * `waiting` when it is installed or started and its first evidence has not
 * come, `attention` when a signal says it fell short, `to_do` when nothing
 * has started. A step that does not apply, or waits on research, is `to_do`.
 */
export const GET_STARTED_STATES = [
  'done',
  'waiting',
  'attention',
  'to_do',
] as const;
export type GetStartedState = (typeof GET_STARTED_STATES)[number];

/**
 * Why a step does not apply, or why it needs attention. The surfaces are the
 * Brand Vault's: `no_web_surface` is no website or web app, `no_server_surface`
 * no API, web app, sign-up or MCP server, `no_sign_in_surface` no sign-up or
 * web app. `agent_access_off`: the organization does not allow agent access.
 * `readiness_off`: agent readiness is off for the workspace, so no scan can
 * start. `research_failed`: the newest research run failed. `browser_only`:
 * only the browser script has sent events, so agents that never run
 * JavaScript leave no steps. `github_paused`: GitHub paused the connection.
 */
export const GET_STARTED_REASONS = [
  'no_web_surface',
  'no_server_surface',
  'no_sign_in_surface',
  'no_mcp_server',
  'agent_access_off',
  'readiness_off',
  'research_failed',
  'browser_only',
  'github_paused',
] as const;
export type GetStartedReason = (typeof GET_STARTED_REASONS)[number];

export const getStartedParamsSchema = z
  .object({ workspaceId: canonicalUuidSchema })
  .strict()
  .meta({ id: 'GetStartedParams' });

export const getStartedStepSchema = z
  .object({
    id: z.enum(GET_STARTED_STEPS),
    applies: z.enum(GET_STARTED_APPLIES),
    state: z.enum(GET_STARTED_STATES),
    /** Set when `applies` is `no`, or `state` is `attention`; else null. */
    reason: z.enum(GET_STARTED_REASONS).nullable(),
  })
  .strict()
  .meta({ id: 'GetStartedStep' });

export const getStartedChecklistSchema = z
  .object({
    steps: z.array(getStartedStepSchema),
    /** Whether someone closed the sidebar section, for the whole workspace. */
    closed: z.boolean(),
  })
  .strict()
  .meta({ id: 'GetStartedChecklist' });

export type GetStartedStep = z.infer<typeof getStartedStepSchema>;
export type GetStartedChecklist = z.infer<typeof getStartedChecklistSchema>;
