import type {
  ConnectApproveRequest,
  ConnectFinish,
  ConnectRequest,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import {
  accessContextService,
  AgentAccessDisabledError,
  type IdentityContext,
  OrganizationContextInvalidError,
} from '../../access/access-context-service.js';
import { AuthorizationError, NotFoundError } from '../../errors/index.js';
import {
  type ConnectedAppAuthServer,
  type OrganizationSwitchPolicy,
  type PendingSignIn,
  SwitchRefusedError,
} from '../../ports/connected-app-auth-server.js';
import type { AgentAccessService } from '../agent-access/index.js';
import { signTicket } from './ticket.js';

/**
 * Approving an MCP host or the CLI, and what the CLI's organization switch asks (§8a). The person is
 * signed in on the web app; the sign-in server never sees their password.
 */

/** Bounded like every list: more organizations than anyone belongs to. */
const ORGANIZATIONS_LIMIT = 100;

/** Told of an approval once its grant is recorded; it must not throw. */
export interface ConnectApprovalObserver {
  onApproved(grant: {
    readonly grantId: string;
    readonly userId: string;
    readonly orgId: string;
    /** A device sign-in (the CLI's), rather than a browser return. */
    readonly deviceSignIn: boolean;
  }): void;
}

export interface ConnectService {
  describe(identity: IdentityContext, uid: string): Promise<ConnectRequest>;
  approve(
    identity: IdentityContext,
    uid: string,
    input: ConnectApproveRequest,
    observer?: ConnectApprovalObserver,
  ): Promise<ConnectFinish>;
  deny(identity: IdentityContext, uid: string): Promise<ConnectFinish>;
}

export interface ConnectServiceDependencies {
  readonly database: DatabaseRuntime['db'];
  readonly server: Pick<
    ConnectedAppAuthServer,
    'issuer' | 'pendingSignIn' | 'grant'
  >;
  readonly ticketKey: Buffer;
  readonly now?: () => Date;
}

/** Only the person themself approves: a support session cannot. */
function refuseSupportSessions(identity: IdentityContext): void {
  if (identity.principal.mode === 'impersonated_user') {
    throw new AuthorizationError(
      'A support session cannot connect an app for this person. They connect it themselves.',
    );
  }
}

function externalAuthUserIdOf(identity: IdentityContext): string {
  return identity.principal.authority.externalAuthUserId;
}

export function createConnectService(
  deps: ConnectServiceDependencies,
): ConnectService {
  const now = deps.now ?? (() => new Date());
  const db = deps.database;

  async function pendingOf(uid: string): Promise<PendingSignIn> {
    const pending = await deps.server.pendingSignIn(uid);
    // Unknown, finished and expired read the same: the approval page says
    // this sentence and offers nothing else.
    if (pending === undefined) {
      throw new NotFoundError(
        'This sign-in has ended. Start again from your app.',
      );
    }
    return pending;
  }

  function finishUrlOf(uid: string, ticket: string): string {
    const url = new URL(
      `/oauth/interaction/${encodeURIComponent(uid)}/finish`,
      deps.server.issuer,
    );
    url.searchParams.set('ticket', ticket);
    return url.href;
  }

  return {
    async describe(identity, uid) {
      refuseSupportSessions(identity);
      const pending = await pendingOf(uid);
      const organizations =
        await accessContextService.listCurrentUserOrganizations(db, {
          userId: identity.userId,
          limit: ORGANIZATIONS_LIMIT,
        });
      return {
        app: {
          name: pending.clientName ?? null,
          returnHost: pending.returnHost,
        },
        server: pending.resource,
        userCode: pending.device?.userCode ?? null,
        expiresAt: pending.expiresAt.toISOString(),
        organizations: organizations.map((organization) => ({
          id: organization.orgId,
          name: organization.name,
          agentAccess: organization.agentAccessEnabled,
        })),
      };
    },

    async approve(identity, uid, input, observer) {
      refuseSupportSessions(identity);
      const pending = await pendingOf(uid);
      const externalAuthUserId = externalAuthUserIdOf(identity);
      const access =
        await accessContextService.requireOrganizationForConnectedApp(db, {
          externalAuthUserId,
          orgId: input.organizationId,
        });
      const account = {
        externalAuthUserId,
        externalAuthOrgId: access.externalAuthOrgId,
      };
      const grantId = await deps.server.grant({ uid, account });
      observer?.onApproved({
        grantId,
        userId: identity.userId,
        orgId: input.organizationId,
        deviceSignIn: pending.device !== null,
      });
      return {
        finishUrl: finishUrlOf(
          uid,
          signTicket(deps.ticketKey, {
            uid,
            outcome: { kind: 'approved', ...account, grantId },
            now: now(),
          }),
        ),
      };
    },

    async deny(identity, uid) {
      refuseSupportSessions(identity);
      await pendingOf(uid);
      return {
        finishUrl: finishUrlOf(
          uid,
          signTicket(deps.ticketKey, {
            uid,
            outcome: { kind: 'denied' },
            now: now(),
          }),
        ),
      };
    },
  };
}

/** What the CLI's organization switch asks the rest of the API. */
export function createOrganizationSwitchPolicy(deps: {
  readonly database: DatabaseRuntime['db'];
  readonly agentAccess: Pick<AgentAccessService, 'isDisconnected'>;
}): OrganizationSwitchPolicy {
  const db = deps.database;
  return {
    async requireConnected({ account, grantId }) {
      const disconnected = await deps.agentAccess.isDisconnected({
        externalAuthOrgId: account.externalAuthOrgId,
        consentRef: grantId,
      });
      if (disconnected) {
        throw new SwitchRefusedError(
          'This sign-in was disconnected. Run agentrail login again.',
        );
      }
    },
    async externalAuthOrgIdFor({ account, orgId }) {
      try {
        const access =
          await accessContextService.requireOrganizationForConnectedApp(db, {
            externalAuthUserId: account.externalAuthUserId,
            orgId,
          });
        return access.externalAuthOrgId;
      } catch (error) {
        if (error instanceof OrganizationContextInvalidError) {
          throw new SwitchRefusedError(
            'You are not a member of that organization. Run agentrail org use to see yours.',
            { cause: error },
          );
        }
        if (error instanceof AgentAccessDisabledError) {
          throw new SwitchRefusedError(
            'Agent access is off for that organization. Ask an Admin there to turn it back on.',
            { cause: error },
          );
        }
        throw error;
      }
    },
  };
}
