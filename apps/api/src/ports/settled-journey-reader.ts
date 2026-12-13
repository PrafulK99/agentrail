import type { WorkspaceScope } from './raw-event-store.js';

/** A settled journey's version as the settled store holds it. */
export interface SettledJourneyVersion {
  readonly id: string;
  readonly run_id: string;
  readonly last_received_at: Date;
}

/**
 * Where a workspace's settled journeys are read back from, by the hot-window
 * prune before it deletes a journey's rows from PostgreSQL: a row goes only
 * once the settled store holds the same version. The hosted product's is
 * ClickHouse (`createClickHouseSettledJourneysReader`).
 *
 * Reads only the workspace's own rows, whatever ids it is asked for.
 */
export interface SettledJourneyReader {
  findSettledJourneyVersions(
    scope: WorkspaceScope,
    journeyIds: readonly string[],
  ): Promise<SettledJourneyVersion[]>;
}

export type SettledHistoryReader =
  import('./settled-journeys.js').ClickHouseSettledJourneysReader;
