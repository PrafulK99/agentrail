import { z } from 'zod';

import {
  paginatedResponseSchema,
  paginationQuerySchema,
} from './auth-tenancy/common.js';
import { JOURNEY_MCP_METHODS } from './journeys.js';

/**
 * The clients a connector's MCP usage is counted under, from the MCP client
 * name its server's SDK reports. Claude Code counts as Claude; a client that
 * names none of these, or no client at all, counts as other.
 */
export const CONNECTOR_CLIENTS = [
  'claude',
  'chatgpt',
  'codex',
  'cursor',
  'other',
] as const;
export const connectorClientSchema = z.enum(CONNECTOR_CLIENTS);
export type ConnectorClient = z.infer<typeof connectorClientSchema>;

const count = z.number().int().nonnegative();

/** What an MCP call called: a tool, a resource or a prompt. */
export const CONNECTOR_TOOL_METHODS = JOURNEY_MCP_METHODS;
export const connectorToolMethodSchema = z.enum(CONNECTOR_TOOL_METHODS);
export type ConnectorToolMethod = z.infer<typeof connectorToolMethodSchema>;

/** One client's usage on one UTC day, by the day each request started. */
const connectorUsageDaySchema = z.strictObject({
  day: z.iso.date(),
  client: connectorClientSchema,
  calls: count,
  /** Verified signed-in accounts first seen with this client on this day. */
  newAccounts: count,
});

/** One client's usage over the whole window. */
const connectorUsageClientSchema = z.strictObject({
  client: connectorClientSchema,
  calls: count,
  /** Verified signed-in accounts seen with this client in the window. */
  accounts: count,
  /** Of those, the accounts first seen with this client in the window. */
  newAccounts: count,
});

/**
 * One tool, resource or prompt's calls over the last 30 UTC days, by the
 * name the server registered it under; a name longer than 256 characters is
 * cut and labelled with its length and a digest. `answered`, `toolErrors`
 * and `failures` count the calls whose outcome the source said; `calls` may
 * hold more.
 */
export const connectorToolUsageSchema = z.strictObject({
  method: connectorToolMethodSchema,
  name: z.string().min(1).max(256),
  calls: count,
  /** Calls that answered. */
  answered: count,
  /** Tool calls that answered with a result that said it failed (`isError`). */
  toolErrors: count,
  /** Calls whose handler failed: it threw or returned an error. */
  failures: count,
});
export type ConnectorToolUsage = z.infer<typeof connectorToolUsageSchema>;

/**
 * A page of a plugin's tools, resources and prompts by calls, most first. A
 * call counts here when its source named what it called: a server SDK's MCP
 * helpers, or a recording of the MCP request that read a `tools/call`.
 */
export const connectorToolPageSchema = paginatedResponseSchema(
  connectorToolUsageSchema,
  'ConnectorToolPage',
);
export type ConnectorToolPage = z.infer<typeof connectorToolPageSchema>;
export const connectorToolPageQuerySchema = paginationQuerySchema;
export type ConnectorToolPageQuery = z.infer<
  typeof connectorToolPageQuerySchema
>;

/**
 * A plugin's MCP usage over the last 30 UTC days, from the events its
 * deployments' sources sent. Counting runs hourly; `countedThrough` is when
 * every source was last counted up to, null until each has been counted
 * once. Days and clients with no usage are left out.
 */
export const connectorUsageSchema = z.strictObject({
  window: z.strictObject({ from: z.iso.date(), to: z.iso.date() }),
  countedThrough: z.iso.datetime().nullable(),
  days: z.array(connectorUsageDaySchema),
  clients: z.array(connectorUsageClientSchema),
  /**
   * Calls whose source named no tool, resource or prompt; the named ones are
   * paged by `listConnectorTools`.
   */
  unknownToolCalls: count,
  /** Accounts here are distinct across clients: one account on two clients counts once. */
  totals: z.strictObject({ calls: count, accounts: count, newAccounts: count }),
});
export type ConnectorUsage = z.infer<typeof connectorUsageSchema>;
