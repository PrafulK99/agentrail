import { internalEvents, type Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import { PROMPT_SCHEDULE_TICK } from '../../../modules/simulations/prompt-schedule-policy.js';
import type { SimulationPromptScheduleService } from '../../../modules/simulations/prompt-schedule-service.js';
import {
  WORKFLOW_VERSION_READY,
  workflowVersionReadySchema,
} from '../../../modules/workflows/generation-events.js';
import { EventContractError } from '../../event-contract-error.js';
import type {
  ScheduledJob,
  Telemetry,
} from '../../../observability/reporter.js';

/** Inngest's own events that run a scheduled job: its cron tick, or a run started by hand. */
const SCHEDULE_RUNS: ReadonlySet<string> = new Set([
  internalEvents.ScheduledTimer,
  internalEvents.FunctionInvoked,
]);
/** The schedule's clock, which its Sentry monitor shares. */
export const PROMPT_SCHEDULE: ScheduledJob = {
  monitor: 'simulation-prompt-schedule',
  crontab: PROMPT_SCHEDULE_TICK,
};

/**
 * Runs every ready scenario as its workspace's samples and cadence say, a few
 * at a time: on its tick, and when a workflow version turns ready, so a new
 * workspace's first scenarios don't wait up to half an hour for the tick (the
 * user, 2026-11-09). Either way it tops up the one queue; only the tick
 * checks in with the cron monitor.
 *
 * `concurrency: 1` because two runs reading the same due pairs would both
 * launch them. Retrying is safe without it: a launched pair is no longer due,
 * so a retry launches only what is left.
 */
export function createSimulationPromptScheduleFunction(
  inngest: Inngest,
  service: SimulationPromptScheduleService,
  telemetry: Pick<Telemetry, 'startCheckIn' | 'checkIn'>,
) {
  return inngest.createFunction(
    {
      id: 'simulation-prompt-schedule',
      retries: 4,
      concurrency: 1,
      triggers: [
        { cron: PROMPT_SCHEDULE.crontab },
        { event: WORKFLOW_VERSION_READY },
      ],
    },
    async ({ event, step }) => {
      // The cron tick, or someone running it by hand from Inngest: both are
      // the schedule's run. Only the workflow event is a request.
      const onTick = SCHEDULE_RUNS.has(event.name);
      if (!onTick) {
        const parsed = workflowVersionReadySchema.safeParse(event.data);
        if (!parsed.success)
          throw new EventContractError(
            'Workflow version ready contract failed',
            {
              cause: parsed.error,
            },
          );
      }
      const checkInId = onTick
        ? await step.run('check-in-start', () =>
            telemetry.startCheckIn(PROMPT_SCHEDULE),
          )
        : null;
      return step.run('launch-due-scenarios', async () => {
        const launched = await withDatabaseErrorTranslation(() =>
          service.launchDue(),
        );
        if (checkInId !== null) telemetry.checkIn(PROMPT_SCHEDULE, checkInId);
        return { launched };
      });
    },
  );
}
