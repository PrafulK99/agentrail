/** A hint to recount committed work. The event carries no assignment. */
export const RUNNER_WORK_AVAILABLE = 'simulation/work.available';

export const runnerWorkAvailable = {
  name: RUNNER_WORK_AVAILABLE,
  data: {},
};

export type WakeRunner = () => Promise<void>;
