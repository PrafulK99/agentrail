import { z } from 'zod';
import { canonicalUuidSchema } from '@agentrail/contracts';
export const PERFORMANCE_EVIDENCE_ARRIVED =
  'argus/plugin-performance.evidence-arrived';
export const performanceEvidenceArrivedSchema = z.strictObject({
  schemaVersion: z.literal(1),
  orgId: canonicalUuidSchema,
  workspaceId: canonicalUuidSchema,
});
