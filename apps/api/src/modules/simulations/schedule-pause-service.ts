import type { DatabaseRuntime } from '@agentrail/db';

import { auditWriter } from '../../audit/audit-writer.js';
import { recordNotFound } from '../../errors/index.js';
import { supportAttribution } from '../auth-sync-operations/support-context.js';
import {
  lockLiveWorkspaceSchedule,
  setWorkspaceSchedulePause,
} from './schedule-pause-repository.js';

const SCHEDULE_PAUSED = 'simulation_schedule.paused';
const SCHEDULE_RESUMED = 'simulation_schedule.resumed';

/**
 * What an Agentrail operator does to a workspace's prompt schedule, so test
 * workspaces stop spending on runs nobody asked for.
 */
export interface SimulationSchedulePauseService {
  /**
   * Pauses the workspace's prompt schedule, or resumes it, as the operator,
   * on the record. Paused, the schedule launches nothing there; a person's
   * runs, Re-run and Setup's first runs still launch. Unchanged, it records
   * nothing.
   */
  setPaused(input: {
    readonly workspaceId: string;
    readonly paused: boolean;
    readonly operatorRef: string;
    readonly reasonCode: string;
    readonly ticketRef: string | null;
  }): Promise<{ workspaceId: string; paused: boolean }>;
}

export function createSimulationSchedulePauseService(input: {
  readonly database: DatabaseRuntime['db'];
  readonly now?: () => Date;
}): SimulationSchedulePauseService {
  const { database, now = () => new Date() } = input;
  return {
    setPaused(request) {
      // The schedule locks the same row before it launches, so a tick either
      // finished launching before this commits or reads the pause after it.
      return database.transaction().execute(async (tx) => {
        const workspace = await lockLiveWorkspaceSchedule(
          tx,
          request.workspaceId,
        );
        if (!workspace) throw recordNotFound('workspace');
        const result = { workspaceId: workspace.id, paused: request.paused };
        if (
          (workspace.simulation_schedule_paused_at !== null) ===
          request.paused
        ) {
          return result;
        }
        await setWorkspaceSchedulePause(tx, {
          orgId: workspace.org_id,
          workspaceId: workspace.id,
          pausedAt: request.paused ? now() : null,
        });
        await auditWriter.append(tx, {
          orgId: workspace.org_id,
          attribution: supportAttribution(request.operatorRef),
          action: request.paused ? SCHEDULE_PAUSED : SCHEDULE_RESUMED,
          resourceType: 'workspace',
          resourceId: workspace.id,
          metadata: {
            workspaceId: workspace.id,
            reasonCode: request.reasonCode,
            ticketRef: request.ticketRef,
          },
          correlationId: null,
        });
        return result;
      });
    },
  };
}
