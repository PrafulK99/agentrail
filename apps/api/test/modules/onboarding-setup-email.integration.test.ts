import { describe, expect, it } from 'vitest';

import { createSetupEmailService } from '../../src/modules/onboarding/index.js';
import type { NotificationService } from '../../src/modules/notifications/service.js';
import {
  insertActiveOrganizationGraph,
  membershipBuilder,
  organizationBuilder,
  userBuilder,
  workspaceBuilder,
} from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';

/** Records what would be emailed; nothing is published or sent. */
function recordingNotifications() {
  const sent: unknown[] = [];
  const notifications: NotificationService = {
    send: (notification) => {
      sent.push(notification);
      return Promise.resolve();
    },
    sendToEach: (notification) => {
      sent.push(notification);
      return Promise.resolve();
    },
  };
  return { sent, notifications };
}

describe('onboarding setup email', () => {
  it('emails each active Admin of the organization, and nobody else', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const ledgerline = await insertActiveOrganizationGraph(runtime.db, {
        userEmail: 'priya@ledgerline.test',
      });
      const orgId = ledgerline.organization.id;
      await runtime.db
        .updateTable('workspaces')
        .set({ name: 'Ledgerline' })
        .where('org_id', '=', orgId)
        .where('id', '=', ledgerline.workspace.id)
        .execute();
      const person = async (
        email: string,
        membership: { role: 'admin' | 'member'; status: 'active' | 'inactive' },
        userStatus: 'active' | 'disabled' = 'active',
      ) => {
        const user = await userBuilder({ email, status: userStatus }).insert(
          runtime.db,
        );
        await membershipBuilder({
          orgId,
          userId: user.id,
          ...membership,
        }).insert(runtime.db);
      };
      await person('dev@ledgerline.test', { role: 'admin', status: 'active' });
      // A Member, a removed Admin and a deactivated Admin get nothing.
      await person('sam@ledgerline.test', { role: 'member', status: 'active' });
      await person('rita@ledgerline.test', {
        role: 'admin',
        status: 'inactive',
      });
      await person(
        'omar@ledgerline.test',
        { role: 'admin', status: 'active' },
        'disabled',
      );
      // Another organization's Admin gets nothing either.
      await insertActiveOrganizationGraph(runtime.db, {
        userEmail: 'admin@other.test',
      });

      const { sent, notifications } = recordingNotifications();
      const email = createSetupEmailService({
        database: runtime.db,
        notifications,
      });
      const recipients = await email.readRecipients({
        orgId,
        workspaceId: ledgerline.workspace.id,
      });
      if (recipients.kind !== 'found')
        throw new Error('Ledgerline should be found');
      await email.send(recipients);

      expect(
        sent.toSorted((a, b) =>
          JSON.stringify(a).localeCompare(JSON.stringify(b)),
        ),
      ).toEqual([
        {
          type: 'setup_finished',
          to: 'dev@ledgerline.test',
          data: { workspace_name: 'Ledgerline' },
        },
        {
          type: 'setup_finished',
          to: 'priya@ledgerline.test',
          data: { workspace_name: 'Ledgerline' },
        },
      ]);
    });
  }, 120_000);

  it('emails nobody for a deleted workspace or a suspended organization', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const live = await insertActiveOrganizationGraph(runtime.db);
      const deleted = await workspaceBuilder({
        orgId: live.organization.id,
        createdBy: live.user.id,
        deletedBy: live.user.id,
        deletedAt: new Date('2026-11-04T09:00:00.000Z'),
      }).insert(runtime.db);
      const suspendedAdmin = await userBuilder().insert(runtime.db);
      const suspended = await organizationBuilder({
        createdBy: suspendedAdmin.id,
        status: 'disabled',
      }).insert(runtime.db);
      await membershipBuilder({
        orgId: suspended.id,
        userId: suspendedAdmin.id,
      }).insert(runtime.db);
      const suspendedWorkspace = await workspaceBuilder({
        orgId: suspended.id,
        createdBy: suspendedAdmin.id,
      }).insert(runtime.db);

      const email = createSetupEmailService({
        database: runtime.db,
        notifications: recordingNotifications().notifications,
      });

      expect(
        await email.readRecipients({
          orgId: live.organization.id,
          workspaceId: deleted.id,
        }),
      ).toEqual({ kind: 'gone' });
      expect(
        await email.readRecipients({
          orgId: suspended.id,
          workspaceId: suspendedWorkspace.id,
        }),
      ).toEqual({ kind: 'gone' });
    });
  }, 120_000);
});
