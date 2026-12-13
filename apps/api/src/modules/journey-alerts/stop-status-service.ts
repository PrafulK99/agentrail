import type {
  JourneyAlertStopParams,
  JourneyAlertStopState,
  JourneyAlertStopStatus,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import type {
  AccessContextService,
  OrganizationAccessContext,
} from '../../access/access-context-service.js';
import { auditWriter } from '../../audit/audit-writer.js';
import { recordNotFound } from '../../errors/index.js';
import {
  lockStopStatus,
  updateStopMuted,
  updateStopState,
} from './repository.js';

export type StopStatusChange =
  { readonly state: JourneyAlertStopState } | { readonly muted: boolean };

export function createStopStatusService(
  database: DatabaseRuntime['db'],
  access: AccessContextService,
) {
  return function changeStopStatus(
    context: OrganizationAccessContext,
    { workspaceId, stopId }: JourneyAlertStopParams,
    change: StopStatusChange,
  ): Promise<JourneyAlertStopStatus> {
    return database.transaction().execute(async (tx) => {
      const scope = await access.shareWorkspaceFor(tx, context, workspaceId);
      if (scope === undefined) throw recordNotFound('workspace');
      const target = {
        orgId: scope.org_id,
        workspaceId: scope.id,
        stopId,
      };
      const before = await lockStopStatus(tx, target);
      if (before === undefined) throw recordNotFound('stop');

      const after =
        'state' in change
          ? await updateStopState(tx, target, change.state)
          : await updateStopMuted(tx, target, change.muted);
      if (after === undefined) return before;

      const field = 'state' in change ? 'state' : 'muted';
      await auditWriter.append(tx, {
        orgId: scope.org_id,
        attribution: context.attribution,
        action: `journey_alert_stop.${field}_changed`,
        resourceType: 'journey_alert_stop',
        resourceId: stopId,
        metadata: {
          workspaceId: scope.id,
          from: before[field],
          to: after[field],
        },
        correlationId: null,
      });
      return after;
    });
  };
}
