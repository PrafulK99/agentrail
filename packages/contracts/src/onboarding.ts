import { z } from 'zod';

import { ONBOARDING_STEPS } from './auth-tenancy/closed-values.js';
import { canonicalUuidSchema } from './auth-tenancy/common.js';

export const onboardingStepSchema = z.enum(ONBOARDING_STEPS);

export const onboardingParamsSchema = z
  .object({ workspaceId: canonicalUuidSchema })
  .strict()
  .meta({ id: 'OnboardingParams' });

/**
 * `failure_code` is not one of these. A customer cannot act on a provider
 * status, and showing one makes a busy product look broken; the code stays in
 * the row and the logs for whoever is asked why a workspace is stuck.
 *
 * `readyNotice` is whether the ready-to-review notice shows: onboarding is
 * done and nobody in the workspace has dismissed it. When it was dismissed,
 * and by whom, stay in the audit log.
 *
 * A client polls this while the step is `researching` or `generating` and
 * stops otherwise.
 */
export const onboardingResponseSchema = z
  .object({
    step: onboardingStepSchema,
    failed: z.boolean(),
    readyNotice: z.boolean(),
  })
  .strict()
  .meta({ id: 'OnboardingResponse' });

/**
 * The caller sends the step it believes it is on. A mismatch is answered with
 * the current state rather than an error, so a double-click is a no-op instead
 * of a failure, and two administrators continuing at once resolve to exactly
 * one advance.
 *
 * Starting the flow carries no step, because there is no row to disagree with
 * yet.
 */
export const onboardingAdvanceRequestSchema = z
  .object({ step: onboardingStepSchema.optional() })
  .strict()
  .meta({ id: 'OnboardingAdvanceRequest' });

export type OnboardingStep = z.infer<typeof onboardingStepSchema>;
export type OnboardingParams = z.infer<typeof onboardingParamsSchema>;
export type OnboardingResponse = z.infer<typeof onboardingResponseSchema>;
export type OnboardingAdvanceRequest = z.infer<
  typeof onboardingAdvanceRequestSchema
>;
