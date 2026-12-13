import type { Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import type { RecommendationTestService } from '../../../modules/recommendations/index.js';
import {
  SIMULATION_TEST_ENDED,
  simulationTestEndedSchema,
} from '../../../modules/simulation-tests/index.js';
import { EventContractError } from '../../event-contract-error.js';

/**
 * A Recheck ended: its runs
 * are counted by the pass's own code against the recommendation's key, and
 * it becomes Fixed when none hit the problem and every pair that had hit it
 * reached the place in at least two; otherwise the verdict says
 * why. Keyed by recommendation, beside the pass's own concurrency.
 */
export function createRecommendationRecheckEndedFunction(
  inngest: Inngest,
  recommendations: RecommendationTestService,
) {
  return inngest.createFunction(
    {
      id: 'recommendations-recheck-ended',
      retries: 4,
      concurrency: [{ limit: 1, key: 'event.data.recommendationId' }],
      triggers: [
        {
          event: SIMULATION_TEST_ENDED,
          if: 'event.data.twoSided == false && event.data.recommendationId != null',
        },
      ],
    },
    async ({ event, step }) => {
      const parsed = simulationTestEndedSchema.safeParse(event.data);
      if (!parsed.success)
        throw new EventContractError(
          'A Recheck ended with an event that names no test',
          { cause: parsed.error },
        );
      const { recommendationId } = parsed.data;
      if (recommendationId === null)
        throw new EventContractError(
          'A Recheck ended with an event that names no recommendation',
        );
      return step.run('recheck', () =>
        withDatabaseErrorTranslation(() =>
          recommendations.recheckEnded({ ...parsed.data, recommendationId }),
        ),
      );
    },
  );
}
