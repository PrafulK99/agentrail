import { InngestTestEngine } from '@inngest/test';
import { Inngest } from 'inngest';
import pino from 'pino';
import { expect, it, vi } from 'vitest';

import {
  PROMPT_SCHEDULE,
  createSimulationPromptScheduleFunction,
} from '../../../../src/inngest/functions/simulations/prompt-schedule.js';

function engine(telemetry: {
  startCheckIn: () => string;
  checkIn: () => void;
}) {
  return new InngestTestEngine({
    function: createSimulationPromptScheduleFunction(
      new Inngest({
        id: 'prompt-schedule-test',
        logger: pino({ enabled: false }),
      }),
      { launchDue: vi.fn().mockResolvedValue(0) },
      telemetry,
    ),
  });
}

// Fails if someone takes only the cron tick for the schedule's run: a run
// started by hand from Inngest (`inngest/function.invoked`) was read as a
// workflow event, failed its contract, and launched nothing.
it.each(['inngest/scheduled.timer', 'inngest/function.invoked'])(
  'runs the schedule and checks in on %s',
  async (name) => {
    const startCheckIn = vi.fn(() => 'check-in');
    const checkIn = vi.fn();
    const { error } = await engine({ startCheckIn, checkIn }).execute({
      events: [{ name, data: {} }],
    });

    expect(error).toBeUndefined();
    expect(startCheckIn).toHaveBeenCalledWith(PROMPT_SCHEDULE);
    expect(checkIn).toHaveBeenCalledWith(PROMPT_SCHEDULE, 'check-in');
  },
);
