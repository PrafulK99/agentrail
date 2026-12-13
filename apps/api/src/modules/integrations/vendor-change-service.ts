import type { DatabaseRuntime, IntegrationProvider } from '@agentrail/db';

import { auditWriter, type AuditWriter } from '../../audit/audit-writer.js';
import { buildStatusChange } from '../../domain/lifecycle-fields.js';
import type {
  IntegrationVendor,
  VendorAccess,
} from '../../ports/integration-vendor.js';
import type {
  ConnectionEndReason,
  VendorChangeData,
} from './integration-events.js';
import {
  changeConnectionStatus,
  endConnection,
  findConnectionWithCredentials,
  findLiveAccount,
  listLiveConnectionIdsPage,
  renewConnection,
  type CheckedTokens,
} from './repository.js';
import {
  encryptedTokens,
  INTEGRATION_RESOURCE,
  storedConnection,
} from './service.js';

/**
 * What the system does to connections with no person behind it: a vendor's
 * notice that Agentrail was removed, paused or resumed, and a workspace's or
 * an organization's deletion. Every write is
 * from the status it read, so a repeat changes nothing.
 */

/** The deletion job's page: the shared pagination maximum. */
export const DELETION_PAGE_SIZE = 100;

const SYSTEM_ATTRIBUTION = {
  caller: { type: 'system', ref: 'integrations' },
  authorityUserId: null,
  authenticationMode: 'system',
} as const;

export type VendorChangeOutcome =
  | { kind: 'applied' }
  /** No live connection for that account, or the vendor's answer changes nothing. */
  | { kind: 'skipped' };

/**
 * What the vendor said about a connection, kept by the job between asking and
 * writing: plain JSON, its tokens only as stored (encrypted).
 */
export type VendorCheck =
  /** No live connection for that account, or the vendor is not offered. */
  | { kind: 'skipped' }
  | {
      kind: 'checked';
      provider: IntegrationProvider;
      orgId: string;
      workspaceId: string;
      connectionId: string;
      checkedTokens: CheckedTokens;
      state: VendorAccess['state'];
      /** A token pair the check had to obtain, encrypted for the row. */
      renewed?: {
        accessToken: string | null;
        refreshToken: string | null;
        accessTokenExpiresAt: string | null;
      };
    };

export interface IntegrationSystemServiceDependencies {
  database: DatabaseRuntime['db'];
  vendors: Partial<Record<IntegrationProvider, IntegrationVendor>>;
  tokenKey: Buffer;
  audits?: AuditWriter;
  now?: () => Date;
}

export function createIntegrationSystemService({
  database,
  vendors,
  tokenKey,
  audits = auditWriter,
  now = () => new Date(),
}: IntegrationSystemServiceDependencies) {
  return {
    /**
     * A vendor's notice is a prompt to look, never applied as it says: the
     * vendor is asked what Agentrail's access to the account is now, with no
     * transaction open. The answer is the job's own step, so a retry of the
     * write reuses it rather than asking again: a Linear check that had to
     * refresh has already had its old refresh token replaced, and asking
     * again with it would read as removed. A renewed pair leaves here
     * encrypted, never as it is.
     */
    async checkAtVendor(notice: VendorChangeData): Promise<VendorCheck> {
      // The documented lookup with no organization: the vendor signed the
      // account id, and every write takes the row's own scope.
      const row = await findLiveAccount(database, notice);
      const vendor = vendors[notice.provider];
      if (!row || !vendor) return { kind: 'skipped' };
      const access = await vendor.checkAccess(storedConnection(row, tokenKey));
      const renewed =
        access.state === 'live' && access.renewed
          ? encryptedTokens(access.renewed, tokenKey, row.id)
          : undefined;
      return {
        kind: 'checked',
        provider: notice.provider,
        orgId: row.org_id,
        workspaceId: row.workspace_id,
        connectionId: row.id,
        checkedTokens: {
          accessToken: row.access_token,
          refreshToken: row.refresh_token,
        },
        state: access.state,
        ...(renewed
          ? {
              renewed: {
                accessToken: renewed.accessToken,
                refreshToken: renewed.refreshToken,
                accessTokenExpiresAt:
                  renewed.accessTokenExpiresAt?.toISOString() ?? null,
              },
            }
          : {}),
      };
    },

    /**
     * Applies a check's answer in one short transaction, only while the row
     * still holds the tokens that were checked: an Admin who reconnected
     * during the check made its answer stale.
     */
    async applyCheck(check: VendorCheck): Promise<VendorChangeOutcome> {
      if (check.kind === 'skipped') return check;
      return database.transaction().execute(async (tx) => {
        const changedAt = now();
        const scope = {
          orgId: check.orgId,
          workspaceId: check.workspaceId,
          connectionId: check.connectionId,
          checkedTokens: check.checkedTokens,
        };
        let changed: { id: string } | undefined;
        if (check.state === 'gone') {
          changed = await endConnection(tx, {
            ...scope,
            lifecycle: buildStatusChange({
              status: 'disconnected',
              changedBy: null,
              now: changedAt,
            }),
            endedByReason: 'removed_at_vendor',
          });
        } else if (check.state === 'paused') {
          changed = await changeConnectionStatus(tx, {
            ...scope,
            expectedStatus: 'connected',
            lifecycle: buildStatusChange({
              status: 'paused',
              changedBy: null,
              now: changedAt,
            }),
          });
        } else {
          let renewed: { id: string } | undefined;
          if (check.renewed) {
            const expiresAt = check.renewed.accessTokenExpiresAt;
            renewed = await renewConnection(tx, {
              ...scope,
              externalName: undefined,
              tokens: {
                accessToken: check.renewed.accessToken,
                refreshToken: check.renewed.refreshToken,
                accessTokenExpiresAt:
                  expiresAt === null ? null : new Date(expiresAt),
              },
              now: changedAt,
            });
          }
          const resumed = await changeConnectionStatus(tx, {
            ...scope,
            expectedStatus: 'paused',
            lifecycle: buildStatusChange({
              status: 'connected',
              changedBy: null,
              now: changedAt,
            }),
          });
          // A renewed token pair is a change too, audited like the others.
          changed = resumed ?? renewed;
        }
        if (!changed) return { kind: 'skipped' };
        await audits.append(tx, {
          orgId: check.orgId,
          attribution: SYSTEM_ATTRIBUTION,
          action: 'integration_vendor_change',
          resourceType: INTEGRATION_RESOURCE,
          resourceId: check.connectionId,
          metadata: {
            provider: check.provider,
            state: check.state,
            renewed: check.renewed !== undefined,
          },
          correlationId: null,
        });
        return { kind: 'applied' };
      });
    },

    /**
     * One page of a deleted workspace's, or a deleted organization's, live
     * connections, after the last id of the previous page: the deletion job
     * sends one page of work at a time, so its fan-out stays bounded however
     * many there are.
     */
    async liveConnectionsOf(
      deleted: { orgId: string; workspaceId?: string },
      afterId: string | undefined,
    ): Promise<{ connectionId: string; workspaceId: string }[]> {
      const rows = await listLiveConnectionIdsPage(database, {
        orgId: deleted.orgId,
        workspaceId: deleted.workspaceId,
        afterId,
        limit: DELETION_PAGE_SIZE,
      });
      return rows.map((row) => ({
        connectionId: row.id,
        workspaceId: row.workspace_id,
      }));
    },

    /**
     * Removes Agentrail's app at the vendor from a deleted workspace's or
     * organization's connection. Its own step, so its failure — a refusal, a
     * token that does not decrypt, or retries run out — is reported and the
     * connection still ends (`endForDeletion`). A vendor this environment no
     * longer offers cannot be asked.
     */
    async removeForDeletion(input: {
      orgId: string;
      workspaceId: string;
      connectionId: string;
    }): Promise<void> {
      const row = await findConnectionWithCredentials(database, input);
      if (!row || row.status === 'disconnected') return;
      const vendor = vendors[row.provider];
      // The port's own errors, so a refusal stays non-retriable for Inngest.
      if (vendor) await vendor.remove(storedConnection(row, tokenKey));
    },

    /**
     * Ends a deleted workspace's or organization's connection with its reason
     * and its tokens erased, whether or not the vendor removed the app: it is
     * gone, so nothing may act through it, and its vendor account must be
     * free to be connected again.
     */
    async endForDeletion(input: {
      orgId: string;
      workspaceId: string;
      connectionId: string;
      reason: ConnectionEndReason;
    }): Promise<void> {
      await database.transaction().execute(async (tx) => {
        const ended = await endConnection(tx, {
          orgId: input.orgId,
          workspaceId: input.workspaceId,
          connectionId: input.connectionId,
          lifecycle: buildStatusChange({
            status: 'disconnected',
            changedBy: null,
            now: now(),
          }),
          endedByReason: input.reason,
        });
        if (!ended) return;
        await audits.append(tx, {
          orgId: input.orgId,
          attribution: SYSTEM_ATTRIBUTION,
          action:
            input.reason === 'workspace_deleted'
              ? 'integration_workspace_deleted'
              : 'integration_org_deleted',
          resourceType: INTEGRATION_RESOURCE,
          resourceId: input.connectionId,
          metadata: {},
          correlationId: null,
        });
      });
    },
  };
}

export type IntegrationSystemService = ReturnType<
  typeof createIntegrationSystemService
>;
