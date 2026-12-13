import { z } from 'zod';

import { captureRequestUrlsSchema, captureResultsSchema } from './documents.js';

/**
 * A capture request read in a Vercel Sandbox instead of on a readiness
 * worker (capture-to-sandbox LLD, B4): what the API hands the collector's
 * capture entry there, and what the entry reports back.
 */

/**
 * The entry's input: a worker's capture assignment and where to report.
 * The entry fixes its reference time and deadline when it starts, as the
 * worker does when its collector starts, so the sandbox's start does not
 * spend the budget.
 */
export const brandCaptureSandboxInputSchema = z
  .object({
    captureRequestId: z.uuid(),
    urls: captureRequestUrlsSchema,
    budgetSeconds: z.number().int().positive(),
    pageConcurrency: z.number().int().positive(),
    /** The API's origin; the entry appends `/internal/brand-captures/…`. */
    reportOrigin: z.url(),
  })
  .strict();
export type BrandCaptureSandboxInput = z.infer<
  typeof brandCaptureSandboxInputSchema
>;

/**
 * The worker's capture report without `workerId`: the results, and a
 * failure when the capture ended for our reason (the collector broke, or
 * was stopped).
 */
export const brandCaptureSandboxReportSchema = z
  .object({
    results: captureResultsSchema,
    failure: z
      .object({
        ending: z.enum(['failed', 'interrupted']),
        cause: z.string().min(1),
      })
      .strict()
      .optional(),
  })
  .strict();
export type BrandCaptureSandboxReport = z.infer<
  typeof brandCaptureSandboxReportSchema
>;
