import type { GetStepTools, Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import {
  CONNECTION_END_REQUESTED,
  DELETION_PAGE_SIZE,
  type ConnectionEndReason,
  type IntegrationSystemService,
} from '../../../modules/integrations/index.js';

/**
 * Sends one end request per live connection of a deleted workspace or
 * organization, rather than ending
 * them in a loop: a vendor that fails for good then fails only its own
 * connection's job, and every other connection still ends. One page of work
 * at a time: each page's step reads after the last id of the one before.
 */
export async function requestDeletedConnectionsEnd(
  step: GetStepTools<Inngest.Any>,
  system: IntegrationSystemService,
  deleted: { orgId: string; workspaceId?: string },
  reason: ConnectionEndReason,
): Promise<{ connections: number }> {
  let sent = 0;
  let afterId: string | undefined;
  for (let page = 1; ; page += 1) {
    const from = afterId;
    // eslint-disable-next-line no-await-in-loop -- each page starts after the previous page's last id
    const connections = await step.run(`list-${String(page)}`, () =>
      withDatabaseErrorTranslation(() =>
        system.liveConnectionsOf(deleted, from),
      ),
    );
    if (connections.length === 0) break;
    // eslint-disable-next-line no-await-in-loop -- this page's events, before the next page is read
    await step.sendEvent(
      `end-each-${String(page)}`,
      connections.map(({ connectionId, workspaceId }) => ({
        id: `integrations-end:${connectionId}`,
        name: CONNECTION_END_REQUESTED,
        data: { orgId: deleted.orgId, workspaceId, connectionId, reason },
      })),
    );
    sent += connections.length;
    if (connections.length < DELETION_PAGE_SIZE) break;
    afterId = connections.at(-1)?.connectionId;
  }
  return { connections: sent };
}
