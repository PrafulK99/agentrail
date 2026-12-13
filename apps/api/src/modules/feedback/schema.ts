import { z } from 'zod';

export {
  feedbackProjectCardSchema,
  feedbackProjectCreateRequestSchema,
  feedbackProjectDeletionResponseSchema,
  feedbackProjectPageQuerySchema,
  feedbackProjectPageSchema,
  feedbackProjectParamsSchema,
  feedbackProjectSchema,
  feedbackProjectStatusRequestSchema,
  feedbackProjectUpdateRequestSchema,
  feedbackPlacementCreateRequestSchema,
  feedbackPlacementListResponseSchema,
  feedbackPlacementParamsSchema,
  feedbackPlacementRemovalResponseSchema,
  feedbackPlacementSchema,
  feedbackReportJsonSchemaSchema,
  feedbackReportListResponseSchema,
  feedbackReportReceiptSchema,
  feedbackReportSubmissionSchema,
  feedbackSigningSecretCreatedSchema,
  feedbackSigningSecretListResponseSchema,
  feedbackSigningSecretParamsSchema,
  feedbackSigningSecretRevocationResponseSchema,
  feedbackSlugParamsSchema,
  paginationQuerySchema,
  workspaceParamsSchema,
} from '@agentrail/contracts';

// The hosted page's own routes. They answer HTML and Markdown, not JSON, so
// they are not part of the API's contracts.

/** A slug, or a slug followed by `.md` for the text version. */
export const feedbackPageParamsSchema = z
  .object({ slug: z.string().min(1).max(67) })
  .strict();

/**
 * The placement a link carried. Other query parameters, such as a link
 * tracker's, are ignored rather than refused: the page is a link anyone
 * follows.
 */
export const feedbackPageQuerySchema = z.object({
  invite: z.string().trim().min(1).max(64).optional(),
  /**
   * `1` opens the page in test mode, from the project's Setup tab.
   * Any other value is ignored, like a tracker's parameter.
   */
  test: z.literal('1').optional().catch(undefined),
});

/** A form post, as the module's form parser reads it. */
export const feedbackFormBodySchema = z.record(z.string(), z.string());

/**
 * A signed report's two headers: both or neither, each in the form
 * a signature takes. A malformed one is refused for its form here, naming
 * the header, rather than answered later as a signature that does not match.
 */
export const feedbackSignatureHeadersSchema = z
  .object({
    'feedback-timestamp': z
      .string()
      .regex(/^\d{1,12}$/u, 'Send the Unix time in seconds, such as 1791600000')
      .optional(),
    'feedback-signature': z
      .string()
      .regex(
        /^[0-9a-f]{64}$/u,
        'Send the HMAC-SHA256 of "<timestamp>.<body>" as 64 lowercase hex characters',
      )
      .optional(),
  })
  .passthrough()
  .superRefine((headers, context) => {
    const signed = headers['feedback-signature'] !== undefined;
    if ((headers['feedback-timestamp'] !== undefined) !== signed) {
      context.addIssue({
        code: 'custom',
        message:
          'Send Feedback-Timestamp and Feedback-Signature together for a signed report, or neither for an unsigned one',
      });
    }
  });
