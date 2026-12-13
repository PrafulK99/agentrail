import { pipelineStorage } from '../../ports/pipeline-storage.js';
import type { DatabaseExecutor, DatabaseRuntime } from '@agentrail/db';

import { ConfigurationError } from '../../errors/configuration-error.js';
import { recordNotFound } from '../../errors/index.js';
import {
  readsClickHouse,
  type RawCallBound,
  type RawEventStore,
  type RawStoreMode,
  type WorkspaceScope,
} from '../../ports/raw-event-store.js';
import type { RawStoreReader } from '../../ports/raw-clickhouse.js';
import { createPostgresRawStore } from './postgres.js';

export type { RawStoreReader } from '../../ports/raw-clickhouse.js';
export {
  createClickHouseSettledJourneysReader,
  createClickHouseSettledJourneysWriter,
  type ClickHouseSettledJourneysClients,
  type ClickHouseSettledJourneysMaintainer,
  type ClickHouseSettledJourneysReader,
  type ClickHouseSettledJourneysStore,
  type ClickHouseSettledJourneysWriter,
  type SettledEventOwner,
  type SettledInsertOptions,
  type SettledJourneyListRow,
  type SettledJourneyMemberRow,
  type SettledJourneySource,
  type SettledJourneyTotals,
  type SettledRange,
  type SettledJourneyRevisionRow,
  type SettledJourneyRow,
  type SettledJourneysMaintainClient,
  type SettledJourneysReaderClient,
  type SettledJourneysWriterClient,
  type SettledReadOptions,
} from '../../ports/settled-journeys.js';
export { settledReadCutoff } from './settled-cutoff.js';

/** The one place a workspace's mode selects its raw store. */
export function rawStoreFor(
  mode: RawStoreMode,
  executor: DatabaseExecutor,
  options?: {
    readonly reader: RawStoreReader | undefined;
    readonly sequential?: boolean;
    readonly bound?: RawCallBound | null;
  },
): RawEventStore {
  if (!readsClickHouse(mode)) return createPostgresRawStore(executor);
  const reader = options?.reader;
  if (reader?.openRawStore === undefined)
    throw new ConfigurationError(
      'This process has no ClickHouse raw reader for a ClickHouse-reading workspace',
    );
  return reader.openRawStore(executor, {
    sequential: options?.sequential ?? false,
    ...(options?.bound === undefined ? {} : { bound: options.bound }),
  });
}

export async function workspaceRawMode(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
) {
  const workspace = await executor
    .selectFrom('workspaces')
    .select(pipelineStorage(executor).mode('workspaces').as('pipelineMode'))
    .where('org_id', '=', scope.orgId)
    .where('id', '=', scope.workspaceId)
    .executeTakeFirst();
  if (workspace === undefined) throw recordNotFound('workspace');
  return workspace.pipelineMode;
}

export async function rawStoreForWorkspace(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  reader: RawStoreReader | undefined,
  options?: { readonly sequential: boolean },
) {
  return rawStoreFor(await workspaceRawMode(executor, scope), executor, {
    reader,
    ...options,
  });
}

/**
 * Keep PostgreSQL readers on a single snapshot. A ClickHouse reader borrows
 * PostgreSQL connections for its derived state and returns each before the
 * network read, so it never holds a transaction while waiting on ClickHouse.
 */
export async function readWorkspaceRaw<T>(
  db: DatabaseRuntime['db'],
  scope: WorkspaceScope,
  reader: RawStoreReader | undefined,
  read: (
    executor: DatabaseExecutor,
    store: (sequential?: boolean) => RawEventStore,
    mode: RawStoreMode,
  ) => Promise<T>,
): Promise<T> {
  const mode = await workspaceRawMode(db, scope);
  if (readsClickHouse(mode))
    return read(
      db,
      (sequential = false) => rawStoreFor(mode, db, { reader, sequential }),
      mode,
    );
  return db
    .transaction()
    .setIsolationLevel('repeatable read')
    .execute((tx) => read(tx, () => rawStoreFor(mode, tx), mode));
}
