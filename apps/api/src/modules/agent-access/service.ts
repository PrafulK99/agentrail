import type {
  AgentAccess,
  AgentAccessUpdateRequest,
  ConnectedAppListQuery,
  ConnectedAppListResponse,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import {
  accessContextService,
  type IdentityContext,
  type OrganizationAccessContext,
} from '../../access/access-context-service.js';
import { auditWriter } from '../../audit/audit-writer.js';
import {
  decodeTimestampIdCursor,
  encodeTimestampIdCursor,
} from '../../domain/keyset-cursor.js';
import { buildSoftDelete } from '../../domain/lifecycle-fields.js';
import { AuthenticationError, recordNotFound } from '../../errors/index.js';
import type {
  ConnectedAppAuthServer,
  GrantRevokedReason,
} from '../../ports/connected-app-auth-server.js';
import type { ConnectedAppPrincipal } from '../../ports/external-auth-access-token.js';
import { ExternalAuthAdapterError } from '../../ports/external-auth-error.js';
import type { IdentityDirectory } from '../../ports/external-auth.js';
import { supportAttribution } from '../auth-sync-operations/support-context.js';
import {
  disconnectAuthorization,
  findActiveOrganizationIdByExternalAuthId,
  findAuthorizationByConsent,
  findOrganizationAgentAccess,
  insertAuthorization,
  listAuthorizationsPage,
  lockLiveAuthorization,
  lockLiveAuthorizationByConsent,
  lockOrganizationAgentAccess,
  setOrganizationAgentAccess,
  touchAuthorization,
} from './repository.js';

const AGENT_ACCESS_CHANGED = 'organization.agent_access_changed';
const CONNECTED_APP_FIRST_USED = 'connected_app.first_used';
const CONNECTED_APP_DISCONNECTED = 'connected_app.disconnected';

/** Last use is written at most this often, not on every request. */
const LAST_USED_GRANULARITY_MS = 5 * 60_000;

export interface AgentAccessService {
  get(identity: IdentityContext, orgId: string): Promise<AgentAccess>;
  set(
    identity: IdentityContext,
    orgId: string,
    input: AgentAccessUpdateRequest,
  ): Promise<AgentAccess>;
  /**
   * The admin panel's switch, for any organization whatever its status. The
   * operator is the caller on the audit fact; no member's access is checked.
   */
  setBySupport(input: {
    orgId: string;
    enabled: boolean;
    operatorRef: string;
    reasonCode: string;
    ticketRef: string | null;
  }): Promise<AgentAccess>;
  listConnectedApps(
    identity: IdentityContext,
    orgId: string,
    query: ConnectedAppListQuery,
  ): Promise<ConnectedAppListResponse>;
  disconnect(
    identity: IdentityContext,
    orgId: string,
    connectedAppId: string,
  ): Promise<{ disconnectedConnectedAppId: string }>;
  /**
   * Called on every MCP request: records an authorization at its first use,
   * keeps its last use current, and refuses one that was disconnected.
   * `log` is the request's, so a warning carries its request ID.
   */
  recordUse(
    context: OrganizationAccessContext,
    principal: ConnectedAppPrincipal,
    log: WarningLog,
  ): Promise<void>;
  /**
   * The sign-in server ended an authorization's grant: a used refresh token
   * or code came back, or the app revoked its own token. Its row ends too, attributed to the app acting for its person.
   */
  endAuthorization(input: {
    externalAuthOrgId: string;
    consentRef: string;
    reason: GrantRevokedReason;
  }): Promise<void>;
  /**
   * Whether an authorization was disconnected, or its organization is gone:
   * the CLI's organization switch refuses to start from one.
   */
  isDisconnected(input: {
    externalAuthOrgId: string;
    consentRef: string;
  }): Promise<boolean>;
}

interface WarningLog {
  warn(details: object, message: string): void;
}

export interface AgentAccessServiceDependencies {
  readonly database: DatabaseRuntime['db'];
  readonly externalAuth: Pick<IdentityDirectory, 'connectApplicationName'>;
  /**
   * Agentrail's own sign-in server, where it issues connected apps' tokens:
   * it names the apps, and disconnecting ends their tokens there.
   */
  readonly connectedAppAuth?: {
    readonly server: Pick<ConnectedAppAuthServer, 'clientName' | 'revokeGrant'>;
    /** A failure after the fact: logged with `{ err }` and reported. */
    readonly reportError: (error: unknown) => void;
  };
  readonly now?: () => Date;
}

export function createAgentAccessService(
  deps: AgentAccessServiceDependencies,
): AgentAccessService {
  const now = deps.now ?? (() => new Date());
  const db = deps.database;

  /** The app's registered name, or null when WorkOS cannot say: shown as its client ID. */
  async function appNameOf(
    clientId: string,
    log: WarningLog,
  ): Promise<string | null> {
    let name: string;
    try {
      if (deps.connectedAppAuth) {
        const given = await deps.connectedAppAuth.server.clientName(clientId);
        if (given === undefined) return null;
        name = given;
      } else {
        name = await deps.externalAuth.connectApplicationName(clientId);
      }
    } catch (error) {
      if (!(error instanceof ExternalAuthAdapterError)) throw error;
      // The adapter's own error: its kind and provider code, never WorkOS's
      // body.
      log.warn({ err: error, clientId }, 'Connected app name unavailable');
      return null;
    }
    // The app chose its own name when it registered. The column holds 1 to
    // 200 characters once the spaces around it are trimmed; a name outside
    // that is shown as the client ID too, instead of failing every call.
    const characters = [...name.replace(/^ +| +$/gu, '')].length;
    return characters >= 1 && characters <= 200 ? name : null;
  }

  return {
    async get(identity, orgId) {
      const access = await accessContextService.requireOrganization(
        db,
        identity.principal,
        orgId,
      );
      const row = await findOrganizationAgentAccess(db, access.orgId);
      return { enabled: row.agent_access_enabled };
    },

    set(identity, orgId, input) {
      return db.transaction().execute(async (tx) => {
        // Locks the organization's row: a concurrent switch waits its turn.
        const access = accessContextService.requireAdmin(
          await accessContextService.requireOrganizationForMutation(
            tx,
            identity.principal,
            orgId,
          ),
        );
        const current = await findOrganizationAgentAccess(tx, access.orgId);
        if (current.agent_access_enabled === input.enabled) {
          return { enabled: input.enabled };
        }
        await setOrganizationAgentAccess(tx, {
          orgId: access.orgId,
          enabled: input.enabled,
          now: now(),
        });
        await auditWriter.append(tx, {
          orgId: access.orgId,
          attribution: access.attribution,
          action: AGENT_ACCESS_CHANGED,
          resourceType: 'organization',
          resourceId: access.orgId,
          metadata: { enabled: input.enabled },
          correlationId: null,
        });
        return { enabled: input.enabled };
      });
    },

    setBySupport(input) {
      return db.transaction().execute(async (tx) => {
        const current = await lockOrganizationAgentAccess(tx, input.orgId);
        if (!current) {
          throw recordNotFound('organization');
        }
        if (current.agent_access_enabled === input.enabled) {
          return { enabled: input.enabled };
        }
        await setOrganizationAgentAccess(tx, {
          orgId: input.orgId,
          enabled: input.enabled,
          now: now(),
        });
        await auditWriter.append(tx, {
          orgId: input.orgId,
          attribution: supportAttribution(input.operatorRef),
          action: AGENT_ACCESS_CHANGED,
          resourceType: 'organization',
          resourceId: input.orgId,
          metadata: {
            enabled: input.enabled,
            reasonCode: input.reasonCode,
            ticketRef: input.ticketRef,
          },
          correlationId: null,
        });
        return { enabled: input.enabled };
      });
    },

    async listConnectedApps(identity, orgId, query) {
      const access = await accessContextService.requireOrganization(
        db,
        identity.principal,
        orgId,
      );
      const cursor = decodeTimestampIdCursor(
        'connected_app_authorizations',
        query.cursor,
      );
      const rows = await listAuthorizationsPage(db, {
        orgId: access.orgId,
        // An Admin sees the organization's, a Member their own;
        // anyone asking for `mine` gets their own.
        ...(access.role === 'admin' && query.mine !== true
          ? {}
          : { userId: access.userId }),
        ...(cursor ? { cursor } : {}),
        limit: query.limit + 1,
      });
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);
      return {
        items: page.map((row) => ({
          id: row.id,
          appName: row.app_name,
          clientId: row.client_ref,
          interface: row.interface,
          user: { id: row.user_id, email: row.email },
          firstUsedAt: row.first_used_at.toISOString(),
          lastUsedAt: row.last_used_at.toISOString(),
        })),
        nextCursor:
          rows.length > query.limit && last
            ? encodeTimestampIdCursor('connected_app_authorizations', {
                createdAt: last.created_at,
                id: last.id,
              })
            : null,
      };
    },

    async disconnect(identity, orgId, connectedAppId) {
      const disconnected = await db.transaction().execute(async (tx) => {
        const access =
          await accessContextService.requireOrganizationForMutation(
            tx,
            identity.principal,
            orgId,
          );
        const authorization = await lockLiveAuthorization(tx, {
          orgId: access.orgId,
          id: connectedAppId,
        });
        // Your own, or any if you are an Admin. Someone else's looks
        // like one that does not exist, as it does in the Member's list.
        if (
          !authorization ||
          (authorization.user_id !== access.userId && access.role !== 'admin')
        ) {
          throw recordNotFound('connected app');
        }
        await disconnectAuthorization(tx, {
          orgId: access.orgId,
          id: authorization.id,
          fields: buildSoftDelete({ deletedBy: access.userId, now: now() }),
        });
        await auditWriter.append(tx, {
          orgId: access.orgId,
          attribution: access.attribution,
          action: CONNECTED_APP_DISCONNECTED,
          resourceType: 'connected_app',
          resourceId: authorization.id,
          metadata: {
            clientId: authorization.client_ref,
            interface: authorization.interface,
          },
          correlationId: null,
        });
        return { id: authorization.id, consentRef: authorization.consent_ref };
      });
      // The app's tokens end with it, outside the transaction.
      if (deps.connectedAppAuth) {
        try {
          await deps.connectedAppAuth.server.revokeGrant(
            disconnected.consentRef,
          );
        } catch (error) {
          // The authorization is already disconnected, so recordUse refuses
          // its tokens and the cleanup removes them when they end.
          deps.connectedAppAuth.reportError(error);
        }
      }
      return { disconnectedConnectedAppId: disconnected.id };
    },

    async isDisconnected(input) {
      const organization = await findActiveOrganizationIdByExternalAuthId(
        db,
        input.externalAuthOrgId,
      );
      if (!organization) return true;
      const authorization = await findAuthorizationByConsent(db, {
        orgId: organization.id,
        consentRef: input.consentRef,
      });
      // Never used yet, so never recorded and never disconnected.
      return authorization !== undefined && authorization.deleted_at !== null;
    },

    async endAuthorization(input) {
      const organization = await findActiveOrganizationIdByExternalAuthId(
        db,
        input.externalAuthOrgId,
      );
      if (!organization) return;
      await db.transaction().execute(async (tx) => {
        const authorization = await lockLiveAuthorizationByConsent(tx, {
          orgId: organization.id,
          consentRef: input.consentRef,
        });
        // Never used, so never recorded: nothing to end.
        if (!authorization) return;
        await disconnectAuthorization(tx, {
          orgId: organization.id,
          id: authorization.id,
          fields: buildSoftDelete({ deletedBy: null, now: now() }),
        });
        await auditWriter.append(tx, {
          orgId: organization.id,
          attribution: {
            caller: {
              type: 'app',
              ref: authorization.client_ref,
              interface: authorization.interface,
            },
            authorityUserId: authorization.user_id,
            authenticationMode: 'connected_app',
          },
          action: CONNECTED_APP_DISCONNECTED,
          resourceType: 'connected_app',
          resourceId: authorization.id,
          metadata: {
            clientId: authorization.client_ref,
            reason: input.reason,
          },
          correlationId: null,
        });
      });
    },

    async recordUse(context, principal, log) {
      const where = {
        orgId: context.orgId,
        consentRef: principal.externalAuthSessionId,
      };
      const refuseIfDisconnected = (deletedAt: Date | null) => {
        if (deletedAt !== null) {
          throw new AuthenticationError(
            'This connected app was disconnected. Connect it again to continue.',
          );
        }
      };
      const at = now();
      const existing = await findAuthorizationByConsent(db, where);
      if (existing) {
        refuseIfDisconnected(existing.deleted_at);
        await touchAuthorization(db, {
          orgId: context.orgId,
          id: existing.id,
          now: at,
          staleBefore: new Date(at.getTime() - LAST_USED_GRANULARITY_MS),
        });
        return;
      }

      // Outside the transaction: no HTTP while it is open.
      const appName = await appNameOf(principal.caller.ref, log);
      const recorded = await db.transaction().execute(async (tx) => {
        const inserted = await insertAuthorization(tx, {
          orgId: context.orgId,
          userId: context.userId,
          consentRef: principal.externalAuthSessionId,
          clientRef: principal.caller.ref,
          appName,
          interface: principal.caller.interface,
          now: at,
        });
        if (inserted) {
          await auditWriter.append(tx, {
            orgId: context.orgId,
            attribution: context.attribution,
            action: CONNECTED_APP_FIRST_USED,
            resourceType: 'connected_app',
            resourceId: inserted.id,
            // The audit writer adds how the app connected.
            metadata: { clientId: principal.caller.ref },
            correlationId: null,
          });
        }
        return inserted;
      });
      // Another request recorded it first; it may have been disconnected since.
      if (!recorded) {
        const raced = await findAuthorizationByConsent(db, where);
        refuseIfDisconnected(raced?.deleted_at ?? null);
      }
    },
  };
}
