import type { RawCallMessage } from '@agentrail/contracts';

/**
 * The raw-event queue: capture and the repair sweep put calls on it, the ingest worker takes
 * them off. SQS behind it; nothing here names a vendor.
 */
export interface RawEventLog {
  /**
   * Puts one call on the queue, its group the call's workspace. A message
   * over the inline limit is stored as a claim first. Resolves once the
   * queue holds it.
   */
  send(message: RawCallMessage): Promise<void>;
}

/** One message as the queue delivered it to the ingest worker. */
export interface ReceivedRawCall {
  /** The queue's id for the message: stable across redeliveries. */
  readonly messageId: string;
  /** The body as sent: a `RawCallEnvelope` in canonical JSON. */
  readonly body: string;
  /** The message attributes capture set (`RAW_CALL_ATTRIBUTES`), as sent. */
  readonly attributes: Readonly<Record<string, string>>;
  /** When this consumer received it, in epoch milliseconds. */
  readonly receivedAt: number;
}

/**
 * What becomes of the messages of one received batch once the flushes
 * holding them are done: deleted from the queue, or released back to it at
 * once for another receive.
 */
export interface BatchOutcome {
  readonly deleted: readonly ReceivedRawCall[];
  readonly released: readonly ReceivedRawCall[];
}

/**
 * The ingest worker's consumers. Each receives up to ten messages at a time
 * and hands them to `handle`, keeping them hidden from other receives until
 * the outcome arrives; deletion and release follow the outcome.
 */
export interface RawQueueConsumers {
  start(
    handle: (batch: readonly ReceivedRawCall[]) => Promise<BatchOutcome>,
  ): void;
  /** Stops receiving. Batches already received keep waiting for their outcome. */
  pause(): void;
  /** Receives again after `pause`. */
  resume(): void;
  /**
   * Stops receiving for good, at shutdown. A receive in flight ends within
   * its wait; the promise resolves once it has, and every batch received has
   * had its outcome carried out.
   */
  stop(): Promise<void>;
}

/** Where the ingest worker puts a message it cannot store. */
export interface RawDeadLetterQueue {
  /** Sends the message's body on, with why it was refused. */
  send(message: ReceivedRawCall, reason: string): Promise<void>;
}

/** A claim, `claims/` of the raw bucket: a message too large to send inline. */
export interface RawCallClaims {
  read(key: string, bytes: number): Promise<Buffer>;
}
