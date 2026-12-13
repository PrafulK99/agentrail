import type {
  ClickHouseSettledJourneysReader,
  ClickHouseSettledJourneysWriter,
} from './settled-journeys.js';
import type { DatabaseExecutor } from '@agentrail/db';
import type {
  RawCallBound,
  RawEventStore,
  WorkspaceScope,
} from './raw-event-store.js';
import { ConfigurationError } from '../errors/configuration-error.js';

export {
  RawStoreQueryError,
  RawStoreStickyError,
  RawStoreUnavailableError,
} from './raw-event-store.js';

export class TenantPredicateMissingError extends Error {
  override readonly name = 'TenantPredicateMissingError';
}

export interface RawClickHouseScope {
  readonly orgId: string;
  readonly workspaceId: string;
}
export type RawClickHouseUser = 'ingest' | 'linker' | 'dashboard' | 'maintain';
export type RawClickHouseTable =
  | 'raw_calls'
  | 'raw_events'
  | 'raw_frames'
  | 'raw_fingerprints'
  | 'raw_spans'
  | 'raw_logs';
export type SettledClickHouseTable =
  'settled_journeys' | 'settled_journey_members' | 'settled_journey_revisions';
export type ClickHouseTable = string;
export type RawClickHouseRow = Readonly<Record<string, unknown>> & {
  readonly org_id: string;
  readonly workspace_id: string;
};

export interface ExternalTable {
  readonly name: string;
  /** A ClickHouse column declaration, such as `journey_id UUID, event_id String`. */
  readonly structure: string;
  readonly rows: readonly Readonly<Record<string, unknown>>[];
}

export interface QueryOptions {
  readonly sequential: boolean;
  readonly externalTables?: readonly ExternalTable[];
}

export interface RawClickHouseClient {
  openSettledWriter?(): ClickHouseSettledJourneysWriter;
  query<Row>(
    scope: RawClickHouseScope | null | undefined,
    sql: string,
    params: Readonly<Record<string, unknown>>,
    options: QueryOptions,
  ): Promise<Row[]>;
  streamQuery?<Row>(
    scope: RawClickHouseScope,
    sql: string,
    params: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
  ): AsyncIterable<Row>;
  command(
    scope: RawClickHouseScope | null | undefined,
    sql: string,
    params: Readonly<Record<string, unknown>>,
    settings?: Readonly<Record<string, string | number>>,
  ): Promise<void>;
  delete(table: ClickHouseTable, scope: RawClickHouseScope): Promise<void>;
  insert(
    table: ClickHouseTable,
    rows: readonly RawClickHouseRow[] | AsyncIterable<RawClickHouseRow>,
    options: { readonly dedupToken: string },
  ): Promise<void>;
  close(): Promise<void>;
}

export interface CrawlerVisitCount {
  readonly crawler: string;
  readonly visits: number;
}

export interface CrawlerVisitFilter {
  readonly from: Date | null;
  readonly to: Date | null;
  readonly surfaces: readonly string[];
}

export interface RawStoreReader extends Pick<
  RawClickHouseClient,
  'query' | 'streamQuery'
> {
  openSettledReader?(): ClickHouseSettledJourneysReader;
  openRawStore?(
    executor: DatabaseExecutor,
    options: {
      readonly sequential: boolean;
      readonly bound?: RawCallBound | null;
    },
  ): RawEventStore;
  crawlerVisits?(
    scope: WorkspaceScope,
    filter: CrawlerVisitFilter,
  ): Promise<CrawlerVisitCount[]>;
}

export type RawClickHouseClientFactory = (
  url: string,
  user: RawClickHouseUser,
  password: string,
) => RawClickHouseClient & RawStoreReader;

export function requireRawClickHouseClientFactory(
  factory: RawClickHouseClientFactory | undefined,
): RawClickHouseClientFactory {
  if (factory === undefined)
    throw new ConfigurationError(
      'Raw ClickHouse requires the Cloud API entry point',
    );
  return factory;
}
/** Returns the client's credential for roles configured to use this reader. */
export function rawClickHouseReader(
  config: import('../plugins/config.js').RawClickHouseConfig | undefined,
  user: 'linker' | 'dashboard',
  factory: RawClickHouseClientFactory | undefined,
) {
  const password = config?.passwords[user];
  if (config === undefined || password === undefined) return undefined;
  return requireRawClickHouseClientFactory(factory)(config.url, user, password);
}
