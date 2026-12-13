import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * The ids that tie a log line or a report to the work it belongs to. A
 * request's carry its own id, its route and, once access is resolved, who
 * made it and the workspace it names; a job's carry the job, its run, the
 * tenant and record its event names, and the request and user its chain
 * started from (none for a scheduled job).
 */
export interface Correlation {
  requestId?: string;
  /** The route template a request matched, never its raw URL. */
  route?: string;
  orgId?: string;
  userId?: string;
  workspaceId?: string;
  job?: string;
  /** The Inngest run a job's work belongs to. */
  runId?: string;
  scanId?: string;
  simulationRunId?: string;
  journeyId?: string;
  /** An Ask Agentrail conversation an answer job writes in. */
  conversationId?: string;
}

// Node's store that follows one piece of work through every await it makes,
// so nothing has to pass these ids from call to call.
const storage = new AsyncLocalStorage<Correlation>();

/** Runs `work` with `correlation` as the current work's ids. */
export function withCorrelation<T>(correlation: Correlation, work: () => T): T {
  return storage.run(correlation, work);
}

/** The current work's ids, or none outside any request or job. */
export function currentCorrelation(): Correlation | undefined {
  return storage.getStore();
}
