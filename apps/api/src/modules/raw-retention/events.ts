import { z } from 'zod';

/** Sent once a day for each live workspace; the retention job answers it. */
export const RAW_RETENTION_WORKSPACE_REQUESTED =
  'raw-retention/workspace.requested';

export const rawRetentionWorkspaceRequestedSchema = z
  .object({
    schemaVersion: z.literal(1),
    orgId: z.uuid(),
    workspaceId: z.uuid(),
  })
  .strict();

export type RawRetentionWorkspaceRequested = z.infer<
  typeof rawRetentionWorkspaceRequestedSchema
>;
