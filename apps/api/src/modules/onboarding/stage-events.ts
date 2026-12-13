import { z } from 'zod';

import type { ProviderFailureCode } from '../../ports/provider-failure.js';
import { GENERATION_REQUESTED } from '../workflows/generation-events.js';

export const RESEARCH_REQUESTED = 'onboarding/research.requested';
/**
 * Sent when a research run a person started finishes: by generation once it
 * finishes for the run's vault version (the first fill, an Admin's Research
 * again, or onboarding's retry of the first fill's generation), or by the
 * research run itself when it published no version.
 */
export const SETUP_FINISHED = 'onboarding/setup.finished';

/** The two automatic stages: the Brand Vault ends one, generation the other. */
export const AUTOMATIC_STEPS = ['researching', 'generating'] as const;
export type AutomaticStep = (typeof AUTOMATIC_STEPS)[number];

export const onboardingStageRequestedSchema = z
  .object({
    schemaVersion: z.literal(1),
    orgId: z.uuid(),
    workspaceId: z.uuid(),
  })
  .strict();

export type OnboardingStageRequested = z.infer<
  typeof onboardingStageRequestedSchema
>;

export interface OnboardingStagePublisher {
  publish(event: {
    name:
      | typeof RESEARCH_REQUESTED
      | typeof GENERATION_REQUESTED
      | typeof SETUP_FINISHED;
    data: OnboardingStageRequested;
  }): Promise<void>;
}

/**
 * The event that sends the setup email for one research run a person started.
 * Its id is the vault version generation finished for, or, for a run that
 * published no version, the run's own id: a retried send step within
 * Inngest's 24-hour window is dropped, and each run sends once.
 */
export function setupFinishedEvent(
  scope: { orgId: string; workspaceId: string },
  of: { readonly versionId: string } | { readonly researchRunId: string },
) {
  return {
    id:
      'versionId' in of
        ? `onboarding-setup-finished:${of.versionId}`
        : `onboarding-setup-finished:run:${of.researchRunId}`,
    name: SETUP_FINISHED,
    data: {
      schemaVersion: 1 as const,
      orgId: scope.orgId,
      workspaceId: scope.workspaceId,
    },
  };
}

/**
 * Which failures are worth asking again about, from the design's error
 * taxonomy.
 *
 * This applies to reads only. A poll is a plain read, so a transient failure
 * is thrown and the runner retries the step; asking again costs nothing and
 * creates nothing. Creating a research run and generating a setup are each one
 * billed call with no idempotency key, so neither is ever retried and both
 * report every failure as a value.
 *
 * A code cannot survive a thrown error: the runner serializes a step failure,
 * so the class and its fields are gone by the time the function body sees it.
 * Returning a terminal failure rather than throwing it is what keeps the exact
 * code on the row a person is shown.
 */
const RETRIABLE_CODES: ReadonlySet<ProviderFailureCode> = new Set([
  'research_unavailable',
  'generation_unavailable',
]);

export function isRetriableProviderFailure(code: ProviderFailureCode): boolean {
  return RETRIABLE_CODES.has(code);
}
