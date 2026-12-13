import type { Inngest } from 'inngest';
import {
  PERFORMANCE_EVIDENCE_ARRIVED,
  performanceEvidenceArrivedSchema,
  type PerformanceProjectionService,
} from '../../../modules/plugin-performance/index.js';
import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import { EventContractError } from '../../event-contract-error.js';
import {
  reportException,
  type Telemetry,
} from '../../../observability/reporter.js';
class PerformanceProjectionLimitedError extends Error {
  constructor() {
    super(
      'A plugin performance operation exceeds projection capacity. Evidence is retained with a limited run; other operations continue.',
    );
    this.name = 'PerformanceProjectionLimitedError';
  }
}
export function createPerformanceProjectionFunction(
  inngest: Inngest,
  performance: PerformanceProjectionService,
  telemetry: Telemetry,
) {
  return inngest.createFunction(
    {
      id: 'plugin-performance-project',
      retries: 4,
      debounce: { key: 'event.data.workspaceId', period: '10s', timeout: '1m' },
      concurrency: [{ limit: 1, key: 'event.data.workspaceId' }],
      triggers: [{ event: PERFORMANCE_EVIDENCE_ARRIVED }],
    },
    async ({ event, step }) => {
      const parsed = performanceEvidenceArrivedSchema.safeParse(event.data);
      if (!parsed.success)
        throw new EventContractError(
          'Performance projection requires a workspace.',
          { cause: parsed.error },
        );
      const { orgId, workspaceId } = parsed.data;
      const scope = { orgId, workspaceId };
      // Bound each invocation. The final wakeup or the independent sweep drains more.
      for (let index = 0; index < 20; index += 1) {
        // eslint-disable-next-line no-await-in-loop -- each projection reads the preceding committed revision
        const result = await step.run(`project-${String(index)}`, () =>
          withDatabaseErrorTranslation(async () => {
            await performance.enqueueDue(scope);
            return performance.project(scope);
          }),
        );
        if (result.kind === 'limited') {
          const error = new PerformanceProjectionLimitedError();
          inngest.logger.error(
            { err: error },
            'Plugin performance projection deferred',
          );
          reportException(telemetry, error);
        }
        if (result.kind !== 'projected' && result.kind !== 'limited')
          return result;
      }
      await step.sendEvent('continue-projecting', {
        name: PERFORMANCE_EVIDENCE_ARRIVED,
        data: parsed.data,
      });
      return { kind: 'continuing' };
    },
  );
}
