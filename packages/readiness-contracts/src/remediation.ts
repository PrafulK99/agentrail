import { z } from 'zod';
import { agentReadinessFindingSchema } from './results.js';
import { agentReadinessSurfaceSchema } from './surfaces.js';
const id = z.string().min(1).max(8192);
export const remediationEvidenceSchema = z.discriminatedUnion('state', [
  z
    .object({
      evidenceId: id,
      state: z.literal('available'),
      sourceUrl: z.url({ protocol: /^https?$/ }).max(2048),
      capturedAt: z.iso.datetime({ offset: true }),
      facts: z
        .array(
          z
            .object({ name: z.string().max(128), value: z.string().max(2048) })
            .strict(),
        )
        .readonly(),
      snippet: z.string().max(2048).nullable(),
      truncated: z.boolean(),
    })
    .strict(),
  z
    .object({
      evidenceId: id,
      state: z.enum([
        'expired',
        'missing',
        'redacted',
        'integrity_error',
        'omitted',
      ]),
    })
    .strict(),
]);
export const remediationInputSchema = z
  .object({
    reportId: z.uuid(),
    templateVersion: z.literal('readiness-remediation-v1'),
    findings: z
      .array(
        z
          .object({
            findingId: z.string().regex(/^[0-9a-f-]{36}:\d{1,7}$/),
            finding: agentReadinessFindingSchema,
            resourceUrl: z
              .url({ protocol: /^https?$/ })
              .max(2048)
              .nullable(),
            evidence: z.array(remediationEvidenceSchema).readonly(),
          })
          .strict(),
      )
      .readonly(),
    targets: z.array(agentReadinessSurfaceSchema).readonly(),
  })
  .strict();
export type RemediationEvidence = z.infer<typeof remediationEvidenceSchema>;
export type RemediationFinding = z.infer<
  typeof remediationInputSchema
>['findings'][number];
export type RemediationInput = z.infer<typeof remediationInputSchema>;
