/**
 * How far behind the raw-event queue is. Retention reads it so a queue that
 * is backed up (a ClickHouse outage holding messages) never costs a journey
 * the keys a late event would reopen it by.
 */
export interface QueueBacklogProbe {
  /**
   * The age in seconds of the oldest message waiting in the queue; 0 when
   * nothing waits or there is no queue.
   */
  oldestMessageAgeSeconds(): Promise<number>;
}
