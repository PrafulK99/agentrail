import type { Inngest } from 'inngest';
import { z } from 'zod';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import { RUN_JUDGED } from '../../../modules/simulation-judging/judging-events.js';
import {
  SIMULATION_TEST_ENDED,
  SIMULATION_TEST_RUN_SETTLED,
  type SimulationTestsService,
} from '../../../modules/simulation-tests/index.js';
import { EventContractError } from '../../event-contract-error.js';

// Debounce delivers only the last event, of either kind: only the test is read.
const testScopeSchema = z.object({
  orgId: z.uuid(),
  workspaceId: z.uuid(),
  testId: z.uuid(),
});

/**
 * A test's result: a
 * minute after the last of its runs was judged, or settled with no judgment
 * to come, the result is worked out from all its runs and written; once every
 * run settled the test ends and `test.ended` is sent. Keyed by test: two
 * passes would write one row from different reads. A retry is safe: the
 * write is one transaction, and the event is sent only on the transition.
 */
export function createSimulationTestResultFunction(
  inngest: Inngest,
  tests: SimulationTestsService,
) {
  return inngest.createFunction(
    {
      id: 'simulation-tests-result',
      retries: 4,
      debounce: { key: 'event.data.testId', period: '1m', timeout: '10m' },
      concurrency: [{ limit: 1, key: 'event.data.testId' }],
      triggers: [
        { event: RUN_JUDGED, if: 'event.data.testId != null' },
        { event: SIMULATION_TEST_RUN_SETTLED },
      ],
    },
    async ({ event, step }) => {
      const parsed = testScopeSchema.safeParse(event.data);
      if (!parsed.success)
        throw new EventContractError(
          "A test's result was asked for with an event that names no test",
          { cause: parsed.error },
        );
      const ended = await step.run('result', () =>
        withDatabaseErrorTranslation(() => tests.workOutResult(parsed.data)),
      );
      if (ended !== null)
        await step.sendEvent('send-test-ended', {
          name: SIMULATION_TEST_ENDED,
          data: ended,
        });
      return { ended: ended !== null };
    },
  );
}
