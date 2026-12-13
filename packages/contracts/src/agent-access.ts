import { z } from 'zod';

import {
  canonicalDateTimeSchema,
  canonicalEmailSchema,
  canonicalUuidSchema,
  paginatedResponseSchema,
  paginationQuerySchema,
} from './auth-tenancy/common.js';

/** How a connected app reaches Agentrail: an MCP host, or the CLI. */
export const CONNECTED_APP_INTERFACES = ['mcp', 'cli'] as const;
export const connectedAppInterfaceSchema = z.enum(CONNECTED_APP_INTERFACES);

/**
 * Whether connected apps and claimed agents may act for the organization's
 * people. On by default; an Admin can turn it off.
 */
export const agentAccessSchema = z
  .object({ enabled: z.boolean() })
  .strict()
  .meta({ id: 'AgentAccess' });

export const agentAccessUpdateRequestSchema = z
  .object({ enabled: z.boolean() })
  .strict()
  .meta({ id: 'AgentAccessUpdateRequest' });

/**
 * One authorization a connected app acts under: the app, the person it acts
 * for, how it connects, and when it was first and last used.
 */
export const connectedAppSchema = z
  .object({
    id: canonicalUuidSchema,
    /** As the app registered it with WorkOS; null when it could not be read. */
    appName: z.string().min(1).max(200).nullable(),
    clientId: z.string().min(1).max(255),
    interface: connectedAppInterfaceSchema,
    user: z
      .object({ id: canonicalUuidSchema, email: canonicalEmailSchema })
      .strict(),
    firstUsedAt: canonicalDateTimeSchema,
    lastUsedAt: canonicalDateTimeSchema,
  })
  .strict()
  .meta({ id: 'ConnectedApp' });

/** `mine=true` lists only the caller's own, whatever their role. */
export const connectedAppListQuerySchema = paginationQuerySchema
  .extend({ mine: z.stringbool().optional() })
  .meta({ id: 'ConnectedAppListQuery' });

/**
 * What a person needs to connect an agent to this deployment: the MCP
 * server's URLs and the CLI's `--env`. Null when this deployment has no MCP
 * server, or, for the CLI, when the CLI cannot reach it (a local API).
 */
export const agentSetupSchema = z
  .object({
    mcpUrl: z.url().nullable(),
    readOnlyMcpUrl: z.url().nullable(),
    cliEnvironment: z.enum(['prod', 'dev']).nullable(),
  })
  .strict()
  .meta({ id: 'AgentSetup' });

export const connectedAppListResponseSchema = paginatedResponseSchema(
  connectedAppSchema,
  'ConnectedAppListResponse',
);

export const connectedAppParamsSchema = z
  .object({ orgId: canonicalUuidSchema, connectedAppId: canonicalUuidSchema })
  .strict()
  .meta({ id: 'ConnectedAppParams' });

export const connectedAppDisconnectResponseSchema = z
  .object({ disconnectedConnectedAppId: canonicalUuidSchema })
  .strict()
  .meta({ id: 'ConnectedAppDisconnectResponse' });

export type ConnectedAppInterface = z.infer<typeof connectedAppInterfaceSchema>;
export type AgentAccess = z.infer<typeof agentAccessSchema>;
export type AgentAccessUpdateRequest = z.infer<
  typeof agentAccessUpdateRequestSchema
>;
export type ConnectedApp = z.infer<typeof connectedAppSchema>;
export type ConnectedAppListResponse = z.infer<
  typeof connectedAppListResponseSchema
>;
export type ConnectedAppParams = z.infer<typeof connectedAppParamsSchema>;
export type ConnectedAppListQuery = z.infer<typeof connectedAppListQuerySchema>;
export type AgentSetup = z.infer<typeof agentSetupSchema>;

/**
 * Approving an MCP host or the CLI at `/connect`.
 * A pending sign-in is named by
 * the id the sign-in server gave it.
 */
export const connectRequestParamsSchema = z
  .object({ uid: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/u) })
  .strict();

export const connectRequestSchema = z
  .object({
    app: z
      .object({
        /** The name the app gave itself; null when it gave none. */
        name: z.string().nullable(),
        /** Where the browser goes back to; null for the CLI's sign-in. */
        returnHost: z.string().nullable(),
      })
      .strict(),
    server: z.enum(['full', 'read_only']),
    /** The code the person confirmed, for the CLI's sign-in. */
    userCode: z.string().nullable(),
    expiresAt: canonicalDateTimeSchema,
    organizations: z.array(
      z
        .object({
          id: canonicalUuidSchema,
          name: z.string(),
          agentAccess: z.boolean(),
        })
        .strict(),
    ),
  })
  .strict();

export const connectApproveRequestSchema = z
  .object({ organizationId: canonicalUuidSchema })
  .strict();

export const connectFinishSchema = z.object({ finishUrl: z.url() }).strict();

export type ConnectRequest = z.infer<typeof connectRequestSchema>;
export type ConnectApproveRequest = z.infer<typeof connectApproveRequestSchema>;
export type ConnectFinish = z.infer<typeof connectFinishSchema>;
