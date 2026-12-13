/** A hint to recount committed work. The event carries no work assignment. */
export const READINESS_WORK_AVAILABLE = 'agent-readiness/work.available';

export const readinessWorkAvailable = {
  name: READINESS_WORK_AVAILABLE,
  data: {},
};

export type WakeReadiness = () => Promise<void>;
