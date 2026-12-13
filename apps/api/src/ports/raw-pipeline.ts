import type { DatabaseRuntime } from '@agentrail/db';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { Inngest, InngestFunction } from 'inngest';
import type { DeletableBlobStore } from '@agentrail/blob-storage';
import type { Telemetry } from '../observability/reporter.js';
import type { AppEnvironment, RawArchiveConfig } from '../plugins/config.js';
import type { JourneysService } from '../modules/journey-linking/journeys-service.js';
import type {
  RawStoreReader,
  ClickHouseSettledJourneysReader,
  ClickHouseSettledJourneysWriter,
} from '../adapters/raw-store/index.js';
import type { RawClickHouseClient } from './raw-clickhouse.js';
import type { QueueBacklogProbe } from './queue-backlog-probe.js';
import type { RawEventLog } from './raw-event-log.js';

// Storage adapters report these modes even when the local schema stores no mode.
export type RawPipelineMode =
  'clickhouse' | 'clickhouse_reads' | 'dual' | 'postgres';
export type JourneyStorageMode =
  'clickhouse_settled' | 'dual_write' | 'postgres';

/** Whether this API can take a workspace in a queue mode. */
export interface RawPipelineSettings {
  /** `APP_ENV`; synthetic load-replay workspaces are refused outside local/test/dev. */
  readonly appEnv: AppEnvironment;
  /** `RAW_QUEUE_*` is set. */
  readonly queueConfigured: boolean;
  /** `RAW_CLICKHOUSE_*` is set. */
  readonly clickhouseConfigured: boolean;
  /** `RAW_QUEUE_ONLY_ENABLED` is on: a workspace may enter `clickhouse`. */
  readonly queueOnlyEnabled: boolean;
}

export type RawArchiveFunctions = (input: {
  inngest: Inngest;
  database: DatabaseRuntime['db'];
  telemetry: Telemetry;
  store: DeletableBlobStore;
  /** The raw-event queue's backlog: the landing pass holds an unsettled day. */
  queue: QueueBacklogProbe;
  /** ClickHouse reader for settled journeys of `clickhouse_settled` workspaces. */
  rawReader?: RawStoreReader | undefined;
  /** The commit the API runs (`ApiConfig.gitCommitSha`): absent locally. */
  commitSha: string | undefined;
  now: (() => Date) | undefined;
}) => InngestFunction.Like[];

export type RawQueueFunctions = (input: {
  inngest: Inngest;
  database: DatabaseRuntime['db'];
  telemetry: Telemetry;
  rawEvents: RawEventLog;
  queue: QueueBacklogProbe;
  /** ClickHouse as the linker: reconciliation reads it. */
  reader: Pick<RawClickHouseClient, 'query'>;
  now: (() => Date) | undefined;
}) => InngestFunction.Like[];

export interface RawPipelineExtension {
  readonly archiveStore: (
    config: RawArchiveConfig,
  ) => Promise<DeletableBlobStore>;
  readonly archiveFunctions: RawArchiveFunctions;
  readonly queueFunctions: RawQueueFunctions;
  readonly cutoverFunctions: (input: {
    readonly inngest: Inngest;
    readonly database: DatabaseRuntime['db'];
    readonly writer: ClickHouseSettledJourneysWriter;
    readonly reader: ClickHouseSettledJourneysReader;
    readonly queueBacklog: QueueBacklogProbe;
    readonly settings: RawPipelineSettings;
    readonly now: (() => Date) | undefined;
  }) => InngestFunction.Like[];
  readonly adminRoutes: (input: {
    readonly database: DatabaseRuntime['db'];
    readonly settings: RawPipelineSettings;
    readonly journeys: Pick<
      JourneysService,
      'listForScope' | 'summaryForScope'
    >;
    readonly now?: () => Date;
  }) => FastifyPluginAsync<{ operatorOf: (request: FastifyRequest) => string }>;
}

/** Expressions are fixed by the storage adapter, never derived from request values. */
export interface PipelineStorage {
  mode(alias?: string): import('@agentrail/db').RawBuilder<RawPipelineMode>;
  queueOnly(alias?: string): import('@agentrail/db').RawBuilder<boolean>;
  readonly queuedAt: import('@agentrail/db').RawBuilder<Date | null>;
  readonly enteredAt: import('@agentrail/db').RawBuilder<Date | null>;
  readonly journeyMode: import('@agentrail/db').RawBuilder<JourneyStorageMode>;
  readonly flushedBefore: import('@agentrail/db').RawBuilder<Date | null>;
  stored(alias?: string): import('@agentrail/db').RawBuilder<boolean>;
  readonly deadLettered: import('@agentrail/db').RawBuilder<boolean>;
  readonly settledWorkspaces: import('@agentrail/db').RawBuilder<unknown>;
}
