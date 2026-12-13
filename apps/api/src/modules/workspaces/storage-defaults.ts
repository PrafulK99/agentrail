import { databaseHooks } from '../../ports/database-hooks.js';
import type { DatabaseExecutor } from '@agentrail/db';
import type { RawPipelineSettings } from '../../ports/raw-pipeline.js';
/** What decides where a new workspace keeps its raw events and journeys. */
export type NewWorkspaceStorageSettings = Pick<
  RawPipelineSettings,
  'queueConfigured' | 'clickhouseConfigured' | 'queueOnlyEnabled'
>;

export type NewWorkspaceStorage = object;
export function newWorkspaceStorage(
  tx: DatabaseExecutor,
  settings: NewWorkspaceStorageSettings,
  at: Date,
): NewWorkspaceStorage {
  return databaseHooks(tx)?.newWorkspaceStorage(settings, at) ?? {};
}
