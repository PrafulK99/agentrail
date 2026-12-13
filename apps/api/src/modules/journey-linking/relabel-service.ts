import type { DatabaseRuntime } from '@agentrail/db';

import type { RawStoreReader } from '../../adapters/raw-store/index.js';
import { findWorkspacesWithJourneys } from './relabel-repository.js';
import {
  relabelWorkspaceChunk,
  type RelabelChunkResult,
  type RelabelCursor,
  type RelabelEngine,
  type RelabelSettledStore,
} from './relabel.js';
import type { WorkspaceScope } from './service.js';

export interface JourneyRelabelService {
  listWorkspacesWithJourneys(input: {
    readonly after: WorkspaceScope | null;
    readonly limit: number;
  }): Promise<WorkspaceScope[]>;
  relabelChunk(
    scope: WorkspaceScope,
    options: {
      readonly dryRun: boolean;
      readonly cursor: RelabelCursor;
      readonly maxPages: number;
    },
  ): Promise<RelabelChunkResult>;
}

/**
 * Orchestrates durable background journey relabelling across PostgreSQL and
 * ClickHouse settled rows (`inngest/functions/journey-linking/relabel.ts`).
 */
export function createJourneyRelabelService(input: {
  readonly database: DatabaseRuntime['db'];
  /** The engine that links the journeys it relabels. */
  readonly engine: RelabelEngine;
  readonly rawReader?: RawStoreReader | undefined;
  readonly settled?: RelabelSettledStore | undefined;
}): JourneyRelabelService {
  return {
    listWorkspacesWithJourneys(page) {
      return findWorkspacesWithJourneys(input.database, {
        after: page.after,
        limit: page.limit,
        workspaceIds: null,
        includeSettled: true,
      });
    },
    relabelChunk(scope, options) {
      return relabelWorkspaceChunk(input.database, scope, {
        dryRun: options.dryRun,
        engine: input.engine,
        cursor: options.cursor,
        maxPages: options.maxPages,
        rawReader: input.rawReader,
        settled: input.settled,
      });
    },
  };
}
