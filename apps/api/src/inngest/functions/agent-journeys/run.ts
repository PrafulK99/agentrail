import type { Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import { EventContractError } from '../../event-contract-error.js';
import {
  reportException,
  type Telemetry,
} from '../../../observability/reporter.js';
import {
  AGENT_JOURNEY_WAITING,
  agentJourneyWaitingSchema,
  type JourneyRunService,
} from '../../../modules/agent-journeys/index.js';

/**
 * Journeys started a minute: under the 150 vCPUs a minute Vercel Sandbox
 * gives a Pro team that has been idle (its rate then climbs with use), at the
 * one vCPU a journey's sandbox takes. Runs past it wait their turn, the
 * journey still `waiting`; the hourly sweep ends one still waiting an hour
 * after it was written, whose run then finds it ended and starts nothing, so
 * of more than about 6,000 written at once the last end unstarted. A
 * visitor's journey waits behind them too.
 */
const STARTS_PER_MINUTE = 100;

/**
 * One agent journey, from its start to the check after its sandbox's time
 * limit (decided 2026-10-12). Nothing here waits on the sandbox: the sandbox
 * reports to the API itself. The check ends failed a journey whose sandbox
 * stopped without reporting its end, and stops the sandbox either way.
 *
 * A retried start finds the journey running and only goes on to the check,
 * so a journey never gets a second sandbox.
 *
 * A start that failed ends the journey failed, which is a value, not a
 * throw: it is logged and reported to Sentry here, since only a person can
 * fix what stops sandboxes starting (a revoked token, a Vercel outage).
 * Its sandbox, made but perhaps not set up, is stopped in a step of its own
 * after the report: a revoked token refuses the stop too, and a stop inside
 * the start step threw before the report, while the retry found the journey
 * ended and reported nothing. A stop that keeps failing is reported by the
 * failed-job reporter once its retries run out.
 *
 * Runs start at most `STARTS_PER_MINUTE` a minute, spread evenly, the rest
 * waiting their turn: the hourly readiness job writes a journey for every
 * newly listed company at once (1,967 on 2026-11-20 after an import), and
 * Vercel refuses a sandbox once its vCPU allocation rate is spent (429), so
 * starting them together ended 1,562 failed.
 */
export function createAgentJourneyRunFunction(
  inngest: Inngest,
  input: {
    readonly run: JourneyRunService;
    /** The sandbox's own time limit, which the check waits out. */
    readonly timeLimitMs: number;
    readonly telemetry: Telemetry;
  },
) {
  return inngest.createFunction(
    {
      id: 'agent-journey-run',
      retries: 4,
      throttle: { limit: STARTS_PER_MINUTE, period: '1m' },
      triggers: [{ event: AGENT_JOURNEY_WAITING }],
    },
    async ({ event, step }) => {
      const parsed = agentJourneyWaitingSchema.safeParse(event.data);
      if (!parsed.success)
        throw new EventContractError('Agent journey contract failed', {
          cause: parsed.error,
        });
      const { journeyId } = parsed.data;

      const started = await step.run('start', async () => {
        const outcome = await withDatabaseErrorTranslation(() =>
          input.run.start(journeyId),
        );
        if (outcome.kind === 'ended' && outcome.error) {
          // The journey reads our own sentence; Vercel's words are logged.
          inngest.logger.error(
            { err: outcome.error },
            "the journey's sandbox could not be started",
          );
          reportException(input.telemetry, outcome.error);
        }
        // A string, as before 2026-10-27: a run asleep across a deploy wakes
        // with the old saved result, and `started` must still lead to its check.
        return outcome.kind === 'ended' && outcome.error
          ? 'unstarted'
          : outcome.kind;
      });
      if (started === 'unstarted')
        await step.run('stop-unstarted-sandbox', () =>
          input.run.stop(journeyId),
        );
      if (started !== 'started') return { journeyId, started };

      await step.sleep('wait-out-the-time-limit', input.timeLimitMs);
      const checked = await step.run('check', () =>
        withDatabaseErrorTranslation(() => input.run.check(journeyId)),
      );
      return { journeyId, started, ...checked };
    },
  );
}
