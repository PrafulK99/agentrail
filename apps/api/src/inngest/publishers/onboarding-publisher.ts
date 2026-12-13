import type { Inngest } from 'inngest';

import type { OnboardingStagePublisher } from '../../modules/onboarding/stage-events.js';

/**
 * The advance endpoint sends this after its transaction commits, and a send
 * that fails is recorded as a stage failure by the caller rather than
 * swallowed — a row on an automatic step that nothing picked up is a spinner
 * that never resolves.
 */
export function createOnboardingStagePublisher(
  inngest: Pick<Inngest, 'send'>,
): OnboardingStagePublisher {
  return {
    async publish(event) {
      await inngest.send(event);
    },
  };
}
