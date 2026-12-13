import type { QueueBacklogProbe } from '../../ports/queue-backlog-probe.js';

/**
 * A queue whose oldest unflushed message is older than this is behind:
 * nothing settles in `clickhouse` mode until it catches up.
 */
export const QUEUE_BEHIND_SECONDS = 60;
/** What settlement keeps back beyond the queue's age, for a message in flight. */
export const QUEUE_SETTLE_MARGIN_MS = 5 * 60_000;

/**
 * The latest instant a `clickhouse`-mode workspace's journeys may be counted
 * settled from, in place of now: in that mode a call reaches PostgreSQL only
 * once the ingest worker has flushed it, so a call still on the queue is one
 * the pending read cannot see. `paused` while the queue is behind; else now
 * less the queue's age and a margin. The probe counts messages a worker
 * holds behind an open circuit, and a halted worker's, however long they
 * have been held (`createWorkerAwareBacklogProbe`).
 */
export async function queueSettledAt(
  queue: QueueBacklogProbe,
  at: Date,
): Promise<Date | 'paused'> {
  const ageSeconds = await queue.oldestMessageAgeSeconds();
  if (ageSeconds > QUEUE_BEHIND_SECONDS) return 'paused';
  return new Date(at.getTime() - ageSeconds * 1_000 - QUEUE_SETTLE_MARGIN_MS);
}
