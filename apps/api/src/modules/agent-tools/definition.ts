import {
  canonicalUuidSchema,
  cursorSchema,
  type OrganizationRole,
} from '@agentrail/contracts';
import { z } from 'zod';

import type { ViewName } from './views.js';

/**
 * The first word of every tool name. The CLI turns `<area>_<action>` into
 * `agentrail <area> <action>`, so an area is one word.
 */
export const TOOL_AREAS = [
  'organizations',
  'workspaces',
  'readiness',
  'leaderboard',
  'simulations',
  'topics',
  'tags',
  'evaluations',
  'brand',
  'feedback',
  'analytics',
  'journeys',
  'alerts',
  'sdk',
] as const;

export type ToolArea = (typeof TOOL_AREAS)[number];

/** A tool's area: its name's first word, which the catalog test binds to `TOOL_AREAS`. */
export function areaOf(tool: Pick<AgentTool, 'name'>): string {
  return tool.name.slice(0, tool.name.indexOf('_'));
}

/**
 * MCP tool annotations, which hosts use to decide whether to ask the user
 * before a call. `destructiveHint` is MCP's "may overwrite": true for a tool
 * that changes stored values, false for one that only adds. No tool deletes:
 * deletes and removals are blocked for agents.
 */
export interface AgentToolAnnotations {
  readonly readOnlyHint: boolean;
  readonly destructiveHint: boolean;
  readonly idempotentHint: boolean;
  readonly openWorldHint: boolean;
}

/**
 * One operation an agent can perform, defined once for every interface: the
 * MCP server lists it, the CLI runs it, and the in-product assistant can call
 * it. Input is JSON-native and written for an agent, not copied from a route's
 * query-string encoding.
 */
export interface AgentTool {
  /** `<area>_<action>`, e.g. `simulations_get_run`. */
  readonly name: string;
  readonly title: string;
  /** What the tool returns and when to use it, written for a model. */
  readonly description: string;
  readonly annotations: AgentToolAnnotations;
  /**
   * The least role that may use it. A connection lists and accepts only the
   * tools its user's current role may use, and the service checks again.
   */
  readonly role: OrganizationRole;
  /**
   * Whether Ask Agentrail may offer the tool. Setting it is a product
   * decision, like what agents may do at all.
   */
  readonly chat: boolean;
  readonly input: z.ZodObject;
  /**
   * The operation IDs in agentrail/apps/api/openapi.json this tool performs. Every
   * public operation is covered by a tool or decided in coverage.ts.
   */
  readonly covers: readonly string[];
  /**
   * The MCP Apps view a host shows with its result, if any. The result stays
   * complete without it.
   */
  readonly view?: ViewName;
}

export const READ_ONLY: AgentToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

/** Adds something new; calling it twice adds it twice. */
export const CREATES: AgentToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};

/** Overwrites the values it is given; the same call again changes nothing. */
export const OVERWRITES: AgentToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false,
};

/**
 * Starts work that reaches the open internet: a simulation run, which also
 * spends compute and AI provider credit, or a readiness scan.
 */
export const LAUNCHES: AgentToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
};

/**
 * Changes stored values and starts work that reaches the open internet: a
 * workflow edit, whose new definition runs its readiness checks. A repeat
 * with the same base version is refused, so it is idempotent.
 */
export const OVERWRITES_AND_LAUNCHES: AgentToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: true,
};

/**
 * A request contract's fields, each with a description for a model. The
 * contract stays the one definition of what a write accepts: a handler parses
 * these fields with it again, which applies its rules across fields.
 */
export function described<Shape extends Readonly<Record<string, z.ZodType>>>(
  shape: Shape,
  descriptions: { readonly [Key in keyof Shape]: string },
): Shape {
  return Object.fromEntries(
    Object.entries(shape).map(([key, schema]) => [
      key,
      schema.describe(descriptions[key as keyof Shape]),
    ]),
  ) as Shape;
}

/** The workspace a tool acts in; omitted, the caller's default applies. */
export const workspaceField = canonicalUuidSchema
  .optional()
  .describe(
    'Workspace to use. Omit it to use your default workspace; workspaces_list shows every workspace and which one is the default.',
  );

/** Cursor paging, the same bounds every list route has. */
export const pagingFields = {
  cursor: cursorSchema
    .optional()
    .describe('nextCursor from the previous page; omit it for the first page.'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe('Items per page, 1 to 100. Defaults to 50.'),
};
