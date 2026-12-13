import { z } from 'zod';

import type { ScanRef } from './scan-lifecycle.js';

/** Sent once a finished scan's report has committed; the scan is then scored. */
export const SCAN_REPORTED = 'agent-readiness/scan.reported';

/**
 * Which kind of scan was reported: a workspace's, named by both scope
 * predicates and its id, or a public scan, named by its id alone.
 */
export const scanReportedSchema = z.discriminatedUnion('owner', [
  z
    .object({
      schemaVersion: z.literal(1),
      owner: z.literal('workspace'),
      orgId: z.uuid(),
      workspaceId: z.uuid(),
      scanId: z.uuid(),
    })
    .strict(),
  z
    .object({
      schemaVersion: z.literal(1),
      owner: z.literal('public'),
      scanId: z.uuid(),
      /**
       * Present on a scan a visitor started, which is scored ahead of the
       * others (the function's `priority`). Events sent before visitors
       * could scan predate it, so its absence is their true value.
       */
      visitor: z.literal(true).optional(),
    })
    .strict(),
]);

export type ScanReported = z.infer<typeof scanReportedSchema>;

/** The scan an event names. */
export function scanOf(event: ScanReported): ScanRef {
  return event.owner === 'workspace'
    ? {
        owner: 'workspace',
        orgId: event.orgId,
        workspaceId: event.workspaceId,
        scanId: event.scanId,
      }
    : { owner: 'public', scanId: event.scanId };
}

export interface ScoringPublisher {
  publish(event: {
    name: typeof SCAN_REPORTED;
    data: ScanReported;
  }): Promise<void>;
}
