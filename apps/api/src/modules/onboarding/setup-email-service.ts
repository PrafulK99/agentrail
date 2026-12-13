import type { DatabaseRuntime } from '@agentrail/db';

import { listEffectiveAdminEmails } from '../memberships/repository.js';
import type { NotificationService } from '../notifications/service.js';
import type { Scope } from './service.js';
import { findLiveWorkspaceName } from './setup-email-repository.js';

export type SetupEmailRecipients =
  | { readonly kind: 'gone' }
  | {
      readonly kind: 'found';
      readonly workspaceName: string;
      readonly emails: readonly string[];
    };

/** Telling a workspace's Admins that research they started has finished and generation ran on it. */
export interface SetupEmailService {
  /** The live workspace's name and its organization's active Admins, now. */
  readRecipients(scope: Scope): Promise<SetupEmailRecipients>;
  send(
    recipients: Extract<SetupEmailRecipients, { kind: 'found' }>,
  ): Promise<void>;
}

export function createSetupEmailService(deps: {
  readonly database: DatabaseRuntime['db'];
  readonly notifications: NotificationService;
}): SetupEmailService {
  return {
    async readRecipients(scope) {
      const workspace = await findLiveWorkspaceName(deps.database, scope);
      if (!workspace) return { kind: 'gone' };
      const emails = await listEffectiveAdminEmails(deps.database, scope.orgId);
      return { kind: 'found', workspaceName: workspace.name, emails };
    },
    async send({ workspaceName, emails }) {
      await Promise.all(
        emails.map((to) =>
          deps.notifications.send({
            type: 'setup_finished',
            to,
            data: { workspace_name: workspaceName },
          }),
        ),
      );
    },
  };
}
