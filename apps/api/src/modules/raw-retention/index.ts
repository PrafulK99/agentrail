/**
 * Retention for the tables journey linking derives: a daily job
 * that deletes, workspace by workspace and in batches, what has aged out.
 */
export {
  RAW_RETENTION_WORKSPACE_REQUESTED,
  rawRetentionWorkspaceRequestedSchema,
  type RawRetentionWorkspaceRequested,
} from './events.js';
export {
  RETENTION_STEPS,
  createRawRetentionService,
  type RawRetentionService,
  type RetentionMode,
  type RetentionOutcome,
  type RetentionStep,
  type WorkspaceScope,
} from './service.js';
