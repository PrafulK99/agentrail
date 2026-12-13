import { z } from 'zod';
import { canonicalUuidSchema } from '@agentrail/contracts';

/** One (plugin, source) pair is due to be counted up to `bound`. */
export const CONNECTOR_USAGE_DUE = 'argus/connector-usage.due';
export const connectorUsageDueSchema = z.strictObject({
  schemaVersion: z.literal(1),
  orgId: canonicalUuidSchema,
  workspaceId: canonicalUuidSchema,
  pluginId: canonicalUuidSchema,
  sourceId: canonicalUuidSchema,
  bound: z.iso.datetime(),
});
