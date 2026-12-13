import type { Inngest } from 'inngest';
import type { Logger } from 'pino';
import type { DatabaseRuntime } from '@agentrail/db';
import type { BlobStore } from '@agentrail/blob-storage';

import type { ApiConfig } from '../plugins/config.js';
import type { RolePlan } from '../roles.js';
import type { QueueBacklogProbe } from './queue-backlog-probe.js';
import type { RawEventLog } from './raw-event-log.js';
import type { RawClickHouseClientFactory } from './raw-clickhouse.js';

export type RawQueueOperation =
  | 'send'
  | 'receive'
  | 'delete'
  | 'change-visibility'
  | 'get-attributes'
  | 'get-metric-data';

/**
 * SQS or CloudWatch refused a request, or the request never got an answer.
 * It carries only what is safe to log, never the SDK's error: an AWS
 * signature error repeats the canonical request, session token included, in
 * its message.
 */
export class RawQueueRequestError extends Error {
  override readonly name = 'RawQueueRequestError';

  constructor(
    readonly operation: RawQueueOperation,
    readonly details: {
      /** AWS's error code, such as `AccessDenied` or `QueueDoesNotExist`. */
      readonly code: string | null;
      readonly httpStatus: number | null;
      readonly requestId: string | null;
      /** Node's code for a request with no answer, such as `ECONNRESET`. */
      readonly networkCode: string | null;
    },
  ) {
    const reason = details.code ?? details.networkCode ?? 'no answer';
    const facts = [
      details.httpStatus === null ? null : `HTTP ${String(details.httpStatus)}`,
      details.requestId === null ? null : `request ${details.requestId}`,
    ].filter((fact) => fact !== null);
    super(
      `The raw-event queue's ${operation} failed: ${reason}${facts.length ? ` (${facts.join(', ')})` : ''}`,
    );
  }
}

export interface SqsSettings {
  readonly region: string;
  /**
   * Where SQS answers, for a local or test queue (ElasticMQ). Absent, the
   * queue URL's own host is used, as it is for SQS itself.
   */
  readonly endpoint?: string;
  /** For a local or test queue; absent, the SDK finds the task's role. */
  readonly credentials?: {
    readonly accessKeyId: string;
    readonly secretAccessKey: string;
  };
}

/** The queue's oldest message has an age CloudWatch has not published yet. */
export class QueueBacklogUnknownError extends Error {
  override readonly name = 'QueueBacklogUnknownError';
}

export interface RawQueueComposition {
  readonly app: {
    readonly onReady: (hook: () => Promise<void>) => void;
    readonly onClose: (hook: () => Promise<void>) => void;
    readonly log: Pick<Logger, 'info' | 'warn' | 'error'>;
  };
  readonly config: ApiConfig;
  readonly plan: RolePlan;
  readonly sqs: Pick<SqsSettings, 'endpoint' | 'credentials'> | undefined;
  readonly bucket: BlobStore | undefined;
  readonly inngest: Inngest;
  readonly database: DatabaseRuntime;
  readonly reportFailure: (error: Error) => void;
  readonly rawClickHouseClient: RawClickHouseClientFactory | undefined;
}

export interface RawQueueRuntime {
  readonly events: RawEventLog;
  readonly backlog: QueueBacklogProbe;
  readonly worker?: { readonly alive: () => boolean };
}

export interface ObserverQueueRuntime {
  readonly worker?: { readonly alive: () => boolean };
}
