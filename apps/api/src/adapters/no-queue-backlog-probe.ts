import type { QueueBacklogProbe } from '../ports/queue-backlog-probe.js';

/**
 * The probe while no raw-event queue exists: nothing ever waits. The
 * queue-backed probe replaces it when the ingest worker consumes a queue.
 */
export const noQueueBacklogProbe: QueueBacklogProbe = {
  oldestMessageAgeSeconds: () => Promise.resolve(0),
};
