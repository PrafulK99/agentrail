import type {
  RawPipelineMode,
  JourneyStorageMode,
  PipelineStorage,
} from './raw-pipeline.js';
import { sql, type DatabaseExecutor } from '@agentrail/db';
import { databaseHooks } from './database-hooks.js';

const postgres: PipelineStorage = {
  mode: () => sql<RawPipelineMode>`'postgres'::text`,
  queueOnly: () => sql<boolean>`false`,
  queuedAt: sql<Date | null>`null::timestamptz`,
  enteredAt: sql<Date | null>`null::timestamptz`,
  journeyMode: sql<JourneyStorageMode>`'postgres'::text`,
  flushedBefore: sql<Date | null>`null::timestamptz`,
  stored: () => sql<boolean>`false`,
  deadLettered: sql<boolean>`false`,
  settledWorkspaces: sql``,
};
export function pipelineStorage(db: DatabaseExecutor): PipelineStorage {
  return databaseHooks(db)?.storage ?? postgres;
}
