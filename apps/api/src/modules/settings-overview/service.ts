import type { SettingsOverviewResponse } from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import {
  accessContextService,
  type OrganizationAccessContext,
} from '../../access/access-context-service.js';
import { readSettingsCounts } from './repository.js';

export function createSettingsOverviewService(database: DatabaseRuntime['db']) {
  return {
    async read(
      context: OrganizationAccessContext,
      workspaceId: string,
    ): Promise<SettingsOverviewResponse> {
      const scope = await accessContextService.requireWorkspace(
        database,
        context,
        workspaceId,
      );
      const counts = await readSettingsCounts(database, scope);
      const receiving = Number(counts.receiving);
      const awaitingFirstEvent = Number(counts.awaitingFirstEvent);
      return {
        members: {
          active: Number(counts.activeMembers),
          pending: Number(counts.pendingInvitations),
        },
        agents: { connected: Number(counts.connectedAgents) },
        sources: {
          total: receiving + awaitingFirstEvent,
          receiving,
          awaitingFirstEvent,
        },
        plugins: { total: Number(counts.plugins) },
        feedback: { projects: Number(counts.feedbackProjects) },
      };
    },
  };
}

export type SettingsOverviewService = ReturnType<
  typeof createSettingsOverviewService
>;
