import { databaseHooks } from '../../ports/database-hooks.js';
import type { DatabaseRuntime } from '@agentrail/db';
import type { ClickHouseSettledJourneysWriter } from '../../ports/settled-journeys.js';
import type { AccessContextService } from '../../access/access-context-service.js';
import type { QueueBacklogProbe } from '../../ports/queue-backlog-probe.js';
import type { SettledJourneyReader } from '../../ports/settled-journey-reader.js';
export type SettledPruneReader = SettledJourneyReader;
export interface SettledWorkspaceScope {
  readonly orgId: string;
  readonly workspaceId: string;
}

export interface FlushSettledJourneysInput {
  readonly db: DatabaseRuntime['db'];
  readonly writer: ClickHouseSettledJourneysWriter;
  readonly queueBacklog: QueueBacklogProbe;
  readonly scope: SettledWorkspaceScope;
  readonly run: {
    readonly id: string;
    readonly startedAt: Date;
    readonly settledBefore: Date;
  };
  readonly now?: () => Date;
  readonly accessContext?: AccessContextService;
  /** Rows per keyset page; smaller only in tests. */
  readonly batchSize?: number;
  /** Maximum journeys flushed in a single pass before deferring; smaller only in tests. */
  readonly maxJourneysPerPass?: number;
  /**
   * What the hot-window prune checks rows against before it deletes them
   * from PostgreSQL (`pruneSettledHotWindow`); without it nothing is pruned.
   */
  readonly prune?: { readonly reader: SettledPruneReader };
}

export type FlushSettledJourneysResult =
  | {
      readonly kind: 'skipped';
      readonly reason:
        | 'workspace-gone'
        | 'postgres-mode'
        | 'queue-behind'
        | 'awaiting-backfill'
        | 'watermark-up-to-date';
    }
  | {
      readonly kind: 'flushed';
      readonly journeysFlushed: number;
      readonly membersFlushed: number;
      readonly revisionsFlushed: number;
      readonly flushedBefore: Date;
      readonly hitPassCap: boolean;
      /** Settled journeys the hot-window prune deleted from PostgreSQL. */
      readonly journeysPruned: number;
    };

export async function flushSettledJourneysAfterCommit(
  input: FlushSettledJourneysInput & {
    readonly onOutcome: (result: FlushSettledJourneysResult) => void;
    readonly onDeferred: (error: Error) => void;
    readonly onFailed: (error: unknown) => void;
  },
): Promise<void> {
  await databaseHooks(input.db)?.flushSettledJourneysAfterCommit(input);
}
