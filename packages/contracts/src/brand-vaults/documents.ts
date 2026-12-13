import { z } from 'zod';

/**
 * The documents a research run reads: a capture request's `urls` and
 * `results` (public documents, fetched by the readiness worker) and a run's
 * `sources` (private documents, read in the API). The database checks only
 * that each is an array; these check every element, on write.
 */

/** What reading one document came to (LLD §9's capture status table). */
export const BRAND_DOCUMENT_STATUSES = [
  'read',
  'not_found',
  'blocked',
  'login_wall',
  'needs_javascript',
  'timeout',
] as const;
export const brandDocumentStatusSchema = z.enum(BRAND_DOCUMENT_STATUSES);
export type BrandDocumentStatus = z.infer<typeof brandDocumentStatusSchema>;

const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/);
const unreadStatusSchema = brandDocumentStatusSchema.exclude(['read']);

// A hash exactly when the document was read: its bytes are stored under it.
function withOutcome<Shape extends z.ZodRawShape>(shape: Shape) {
  return z.discriminatedUnion('status', [
    z.strictObject({
      ...shape,
      status: z.literal('read'),
      sha256: sha256Schema,
    }),
    z.strictObject({ ...shape, status: unreadStatusSchema }),
  ]);
}

/** One public URL a capture request asks the worker to read. */
export const captureRequestUrlSchema = z.strictObject({
  url: z.string(),
  kind: z.string(),
});
export type CaptureRequestUrl = z.infer<typeof captureRequestUrlSchema>;
/** `brand_capture_requests.urls`: never empty. */
export const captureRequestUrlsSchema = z.array(captureRequestUrlSchema).min(1);
/**
 * `brand_research_runs.reused_urls`: what the run took from a read under 24
 * hours old instead of asking for it, as asked; empty when it reused nothing.
 */
export const researchRunReusedUrlsSchema = z.array(captureRequestUrlSchema);

/** What the worker fetched for one requested URL, from its report. */
export const captureResultSchema = withOutcome({
  url: z.string(),
  finalUrl: z.string(),
});
export type CaptureResult = z.infer<typeof captureResultSchema>;
/** `brand_capture_requests.results`. */
export const captureResultsSchema = z.array(captureResultSchema);

/** One private document the run read in the API. */
export const researchRunSourceSchema = withOutcome({
  url: z.string(),
  kind: z.string(),
});
export type ResearchRunSource = z.infer<typeof researchRunSourceSchema>;
/** `brand_research_runs.sources`. */
export const researchRunSourcesSchema = z.array(researchRunSourceSchema);
