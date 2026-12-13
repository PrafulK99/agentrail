import { createBlobStore } from '@agentrail/blob-storage/construction';
import { createApiDatabase } from '../database.js';
import { loadConfig } from '../plugins/config.js';

export const coreCliRuntime = {
  loadConfig,
  createDatabase: createApiDatabase,
  createBlobStore,
};
export type CliRuntime = typeof coreCliRuntime;
