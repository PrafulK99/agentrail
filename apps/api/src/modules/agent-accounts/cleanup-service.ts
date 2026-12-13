import type { DatabaseRuntime } from '@agentrail/db';

import { auditWriter } from '../../audit/audit-writer.js';
import { buildStatusChange } from '../../domain/lifecycle-fields.js';
import type { SimulationInbox } from '../../ports/simulation-inbox.js';
import { agentMailDomainOf, ownAgentAccounts } from './agent-accounts.js';
import {
  disableActiveOrganization,
  disableActiveUser,
  findAgentMailUsers,
  findOrganizationsCreatedBy,
} from './repository.js';

/**
 * The daily clean-up of our own agents' accounts on Agentrail (2026-11-30:
 * brand discovery's agent signed up to Agentrail itself, and each account
 * started another). Keeps the oldest organization one of them ever made,
 * and its creator; suspends every other such organization and disables every
 * other such user. Nothing is deleted, and WorkOS is not touched: the API
 * refuses every request from a disabled user or organization, and the
 * schedules skip a suspended one.
 */

const ATTRIBUTION = {
  caller: { type: 'system', ref: 'agent-accounts-cleanup' },
  authorityUserId: null,
  authenticationMode: 'system',
} as const;

export interface AgentAccountsCleanupResult {
  readonly suspendedOrganizations: number;
  readonly disabledUsers: number;
}

export interface AgentAccountsCleanupService {
  run(): Promise<AgentAccountsCleanupResult>;
}

export function createAgentAccountsCleanupService(deps: {
  readonly database: DatabaseRuntime['db'];
  readonly inbox: Pick<SimulationInbox, 'addressOf'>;
  readonly now?: () => Date;
}): AgentAccountsCleanupService {
  const now = deps.now ?? (() => new Date());
  return {
    async run() {
      const candidates = await findAgentMailUsers(
        deps.database,
        agentMailDomainOf(deps.inbox),
      );
      const own = await ownAgentAccounts(deps.database, deps.inbox, candidates);
      // Oldest first, whatever their status, so the kept one never moves to
      // a newer organization when the oldest is suspended by hand.
      const organizations = await findOrganizationsCreatedBy(
        deps.database,
        own.map(({ id }) => id),
      );
      const [kept] = organizations;
      let suspendedOrganizations = 0;
      let disabledUsers = 0;
      // Organizations first: disabling a creator does not suspend its
      // organizations here, so each write is its own.
      for (const organization of organizations) {
        if (organization.id === kept?.id) continue;
        // One transaction per organization, one after another.
        // eslint-disable-next-line no-await-in-loop
        const suspended = await deps.database
          .transaction()
          .execute(async (transaction) => {
            const changed = await disableActiveOrganization(
              transaction,
              organization.id,
              buildStatusChange({
                status: 'disabled',
                changedBy: null,
                now: now(),
              }),
            );
            if (changed === undefined) return false;
            await auditWriter.append(transaction, {
              orgId: organization.id,
              attribution: ATTRIBUTION,
              action: 'organization.agent_account_suspended',
              resourceType: 'organization',
              resourceId: organization.id,
              metadata: {},
              correlationId: null,
            });
            return true;
          });
        if (suspended) suspendedOrganizations += 1;
      }
      for (const user of own) {
        if (user.id === kept?.created_by) continue;
        // eslint-disable-next-line no-await-in-loop
        const disabled = await deps.database
          .transaction()
          .execute(async (transaction) => {
            const changed = await disableActiveUser(
              transaction,
              user.id,
              buildStatusChange({
                status: 'disabled',
                changedBy: null,
                now: now(),
              }),
            );
            if (changed === undefined) return false;
            await auditWriter.append(transaction, {
              orgId: null,
              attribution: ATTRIBUTION,
              action: 'user.agent_account_disabled',
              resourceType: 'user',
              resourceId: user.id,
              metadata: {},
              correlationId: null,
            });
            return true;
          });
        if (disabled) disabledUsers += 1;
      }
      return { suspendedOrganizations, disabledUsers };
    },
  };
}
