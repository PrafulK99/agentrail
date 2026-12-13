import { databaseHooks } from '../../ports/database-hooks.js';
import type { DatabaseExecutor } from '@agentrail/db';
import type { HiddenJourneyWindow } from '../../domain/hidden-journey-windows.js';
export async function readHiddenJourneyWindows(
  executor: DatabaseExecutor,
  orgId: string,
): Promise<HiddenJourneyWindow[]> {
  return (
    databaseHooks(executor)?.readHiddenJourneyWindows(executor, orgId) ?? []
  );
}
export async function readAlertPausedJourneyWindows(
  executor: DatabaseExecutor,
  orgId: string,
): Promise<HiddenJourneyWindow[]> {
  return (
    databaseHooks(executor)?.readAlertPausedJourneyWindows(executor, orgId) ??
    []
  );
}
