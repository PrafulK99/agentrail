/**
 * Where captured MCP and WebMCP payloads are kept: object storage, never the
 * database. One ingest
 * call's payloads go into one object, each part compressed on its own, so
 * one part is read back without decoding the rest.
 */

/** One call's captured content, as its SDK's redact hook let it through. */
export interface PayloadPart {
  readonly eventId: string;
  readonly request: string | null;
  readonly response: string | null;
  readonly requestTruncated: boolean;
  readonly responseTruncated: boolean;
}

/** A stored part's place in its object: where it starts, and how long it is. */
export interface PayloadRange {
  readonly offset: number;
  readonly length: number;
}

/** Where one call's parts were put. */
export interface StoredPayload {
  readonly eventId: string;
  readonly objectKey: string;
  readonly request: PayloadRange | null;
  readonly response: PayloadRange | null;
  readonly requestTruncated: boolean;
  readonly responseTruncated: boolean;
}

/** Where a stored payload's request and response sit, null for one not kept. */
export interface PayloadRanges {
  readonly request: PayloadRange | null;
  readonly response: PayloadRange | null;
}

export interface PayloadStore {
  /**
   * Writes one object holding every part, under the workspace and the day,
   * and says where each part sits in it. A call with no content to keep
   * writes nothing. The write has a deadline of its own, and past it fails
   * as storage that did not answer.
   */
  put(input: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly at: Date;
    readonly parts: readonly PayloadPart[];
    /** The request's own: storage stops when the request does. */
    readonly signal?: AbortSignal;
  }): Promise<StoredPayload[]>;
  /** A payload's request and response text, read from its object at once. */
  read(input: {
    readonly objectKey: string;
    readonly parts: PayloadRanges;
    readonly signal?: AbortSignal;
  }): Promise<{
    readonly request: string | null;
    readonly response: string | null;
  }>;
}

/**
 * Object storage refused, could not be reached, or did not answer in time.
 * The ingest call is stored without its payloads, which are counted as
 * dropped; it is never refused.
 */
export class PayloadStorageFailedError extends Error {
  override readonly name = 'PayloadStorageFailedError';
}

/** A stored object is gone: the bucket expired it, or it was never written. */
export class PayloadObjectMissingError extends Error {
  override readonly name = 'PayloadObjectMissingError';
}
