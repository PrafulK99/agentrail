import { z } from 'zod';

export {
  brandVaultCompetitorCreateRequestSchema,
  brandVaultCompetitorCreateResponseSchema,
  brandVaultCompetitorDomainRequestSchema,
  brandVaultCompetitorDomainResponseSchema,
  brandVaultEntityParamsSchema,
  brandVaultFactCreateRequestSchema,
  brandVaultFactDeletionResponseSchema,
  brandVaultFactEditRequestSchema,
  brandVaultFactParamsSchema,
  brandVaultFactSchema,
  brandVaultFactSourcesResponseSchema,
  brandVaultResearchRequestResponseSchema,
  brandVaultResearchResponseSchema,
  brandVaultResponseSchema,
  brandVaultVersionParamsSchema,
  brandVaultVersionResponseSchema,
  brandVaultWorkspaceParamsSchema,
} from '@agentrail/contracts';

// A capture request's sandbox routes.
export {
  agentReadinessCaptureReportResponseSchema as captureReportResponseSchema,
  brandCaptureSandboxReportSchema,
} from '@agentrail/contracts';

export const captureParamsSchema = z
  .object({ captureRequestId: z.uuid() })
  .strict();

/** A document's path: its request, and the SHA-256 it is named by. */
export const captureDocumentParamsSchema = z
  .object({
    captureRequestId: z.uuid(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/u),
  })
  .strict();

export const captureDocumentHeadersSchema = z.object({
  'content-length': z.coerce.bigint().nonnegative(),
});

/** A document taken: the entry reads only the status. */
export const captureDocumentStoredResponseSchema = z
  .object({ stored: z.literal(true) })
  .strict();
