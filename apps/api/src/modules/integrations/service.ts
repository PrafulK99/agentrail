import type {
  IntegrationCallbackRequest,
  IntegrationCallbackResult,
  IntegrationConnection,
  IntegrationConnectionList,
  IntegrationReturnTo,
  SlackAlertChannel,
  SlackChannelList,
} from '@agentrail/contracts';
import type { DatabaseRuntime, IntegrationProvider } from '@agentrail/db';

import {
  accessContextService,
  type AccessContextService,
  type OrganizationAccessContext,
  type OrganizationAdminContext,
} from '../../access/access-context-service.js';
import { auditWriter, type AuditWriter } from '../../audit/audit-writer.js';
import { buildStatusChange } from '../../domain/lifecycle-fields.js';
import {
  ConfigurationError,
  InvariantViolationError,
  isPostgreSqlError,
  recordNotFound,
  RetryableThirdPartyError,
  TerminalThirdPartyError,
} from '../../errors/index.js';
import {
  IntegrationConnectRejectedError,
  IntegrationConnectUnavailableError,
  IntegrationReadRejectedError,
  IntegrationReadUnavailableError,
  IntegrationRemoveRejectedError,
  IntegrationRemoveUnavailableError,
  type IntegrationVendor,
  type SlackChannelEntry,
  type SlackMessenger,
  type StoredVendorConnection,
  type VendorConnectOutcome,
} from '../../ports/integration-vendor.js';
import { signConnectState, verifyConnectState } from './connect-state.js';
import type { IntegrationEventPublisher } from './integration-events.js';
import {
  GithubInstallationNotAccessibleError,
  IntegrationAccountTakenError,
  IntegrationAlreadyConnectedError,
  IntegrationLinkInvalidError,
  IntegrationUnavailableError,
  vendorDisplayName,
} from './errors.js';
import {
  endConnection,
  findConnectedSlack,
  findConnectionWithCredentials,
  findListedConnection,
  findLiveWorkspaceConnection,
  insertConnection,
  listWorkspaceConnections,
  lockLiveAccount,
  newConnectionId,
  renewConnection,
  setSlackAlertChannel,
  type StoredTokens,
  type WorkspaceScope,
} from './repository.js';
import {
  connectStateKeyFrom,
  decryptToken,
  encryptToken,
} from './token-cipher.js';

/**
 * Connecting, showing and disconnecting a workspace's Slack, Linear and
 * GitHub, one connection per vendor. A vendor call never runs inside a transaction: each write is a
 * short transaction after it.
 */

export const INTEGRATION_RESOURCE = 'integration_connection';

/** The order the page shows vendors in. */
const PAGE_ORDER: readonly IntegrationProvider[] = [
  'slack',
  'linear',
  'github',
];

export interface IntegrationServiceDependencies {
  database: DatabaseRuntime['db'];
  /** The vendors this environment offers; one that is absent is not available. */
  vendors: Partial<Record<IntegrationProvider, IntegrationVendor>>;
  tokenKey: Buffer;
  /** Set whenever a vendor is: configuration refuses a vendor without it. */
  webAppUrl: string | undefined;
  /**
   * A committed GitHub connection asks the Brand Vault to read its sources.
   */
  brandVault: {
    publisher: Pick<IntegrationEventPublisher, 'connectionCompleted'>;
    /** Reports a failure kept as a value: a connection the Brand Vault was not told of. */
    reportFailure: (error: Error) => void;
  };
  /** Lists Slack's channels for the journey-alert channel, where Slack is configured. */
  slack?: SlackMessenger;
  audits?: AuditWriter;
  accessContext?: AccessContextService;
  now?: () => Date;
}

export function createIntegrationService({
  database,
  vendors,
  tokenKey,
  webAppUrl,
  brandVault,
  slack,
  audits = auditWriter,
  accessContext = accessContextService,
  now = () => new Date(),
}: IntegrationServiceDependencies) {
  const stateKey = connectStateKeyFrom(tokenKey);

  function vendorFor(provider: IntegrationProvider): IntegrationVendor {
    const vendor = vendors[provider];
    if (!vendor) throw new IntegrationUnavailableError(provider);
    return vendor;
  }

  function redirectUri(provider: IntegrationProvider): string {
    if (webAppUrl === undefined) {
      throw new ConfigurationError(
        'Integrations send people back to the web app, so WEB_APP_URL must be set',
      );
    }
    return new URL(`/integrations/callback/${provider}`, webAppUrl).toString();
  }

  async function scopeOf(
    context: OrganizationAccessContext,
    workspaceId: string,
  ): Promise<WorkspaceScope> {
    const workspace = await accessContext.requireWorkspace(
      database,
      context,
      workspaceId,
    );
    return { orgId: workspace.orgId, workspaceId: workspace.workspaceId };
  }

  // Access is re-resolved inside the transaction, under the organization and
  // workspace locks a workspace deletion also takes: a membership revoked, or
  // a workspace deleted, while the vendor answered gets no write.
  async function lockedScope(
    tx: DatabaseRuntime['db'],
    context: OrganizationAdminContext,
    workspaceId: string,
  ) {
    const organization = await accessContext.requireOrganizationForMutation(
      tx,
      context.principal,
      context.orgId,
    );
    const admin = accessContext.requireAdmin(organization);
    const workspace = await accessContext.shareLiveWorkspace(tx, {
      orgId: admin.orgId,
      workspaceId,
    });
    if (!workspace) throw recordNotFound('workspace');
    return { admin, orgId: admin.orgId, workspaceId: workspace.id };
  }

  async function listed(
    scope: WorkspaceScope,
    connectionId: string,
  ): Promise<IntegrationConnection> {
    const row = await findListedConnection(database, {
      ...scope,
      connectionId,
    });
    if (!row) throw recordNotFound('integration');
    return toConnection(row);
  }

  /** The connected Slack and its channels, asked of Slack now. */
  async function slackChannelsOf(scope: WorkspaceScope) {
    if (slack === undefined) throw new IntegrationUnavailableError('slack');
    const connection = await findConnectedSlack(database, scope);
    if (!connection) throw recordNotFound('integration');
    const { credentials } = storedConnection(connection, tokenKey);
    // Slack's install always returns a bot token, and a connected row keeps it.
    if (credentials.accessToken === undefined)
      throw new InvariantViolationError(
        'A connected Slack connection holds no token.',
      );
    const channels = await listSlackChannels(slack, credentials.accessToken);
    return { connection, channels };
  }

  return {
    /** The Slack channels an Admin picks the journey-alert channel from. */
    async slackChannels(
      context: OrganizationAdminContext,
      workspaceId: string,
    ): Promise<SlackChannelList> {
      const scope = await scopeOf(context, workspaceId);
      const { connection, channels } = await slackChannelsOf(scope);
      return {
        channels,
        selected:
          connection.alert_channel_id === null ||
          connection.alert_channel_name === null
            ? null
            : {
                id: connection.alert_channel_id,
                name: connection.alert_channel_name,
              },
      };
    },

    /**
     * Saves the journey-alert channel, named as Slack lists it,
     * or clears it, which stops Slack messages.
     */
    async setSlackAlertChannel(
      context: OrganizationAdminContext,
      workspaceId: string,
      channelId: string | null,
    ): Promise<SlackAlertChannel> {
      const scope = await scopeOf(context, workspaceId);
      let channel: SlackChannelEntry | null = null;
      let connectionId: string;
      if (channelId === null) {
        const connection = await findConnectedSlack(database, scope);
        if (!connection) throw recordNotFound('integration');
        connectionId = connection.id;
      } else {
        const listed = await slackChannelsOf(scope);
        channel = listed.channels.find((each) => each.id === channelId) ?? null;
        if (channel === null) throw recordNotFound('Slack channel');
        connectionId = listed.connection.id;
      }
      const saved = await database.transaction().execute(async (tx) => {
        const locked = await lockedScope(tx, context, workspaceId);
        return setSlackAlertChannel(tx, {
          orgId: locked.orgId,
          workspaceId: locked.workspaceId,
          connectionId,
          channel,
          now: now(),
        });
      });
      // Disconnected while Slack answered: there is no channel to keep.
      if (!saved) throw recordNotFound('integration');
      return {
        channel:
          saved.alert_channel_id === null || saved.alert_channel_name === null
            ? null
            : { id: saved.alert_channel_id, name: saved.alert_channel_name },
      };
    },

    async list(
      context: OrganizationAccessContext,
      workspaceId: string,
    ): Promise<IntegrationConnectionList> {
      const scope = await scopeOf(context, workspaceId);
      const rows = await listWorkspaceConnections(database, scope);
      return {
        vendors: PAGE_ORDER.map((provider) => ({
          provider,
          available: vendors[provider] !== undefined,
          connections: rows
            .filter((row) => row.provider === provider)
            .map(toConnection),
        })),
      };
    },

    async connectLink(
      context: OrganizationAdminContext,
      workspaceId: string,
      provider: IntegrationProvider,
      returnTo: IntegrationReturnTo | undefined,
    ): Promise<{ url: string }> {
      const scope = await scopeOf(context, workspaceId);
      const vendor = vendorFor(provider);
      // One per vendor: refused before the Admin approves anything at the
      // vendor. The callback checks again under lock.
      if (await findLiveWorkspaceConnection(database, { ...scope, provider })) {
        throw new IntegrationAlreadyConnectedError();
      }
      const state = signConnectState(
        {
          ...scope,
          userId: context.userId,
          provider,
          ...(returnTo === undefined ? {} : { returnTo }),
        },
        stateKey,
        now(),
      );
      return {
        url: vendor.connectLink({ state, redirectUri: redirectUri(provider) }),
      };
    },

    async complete(
      context: OrganizationAdminContext,
      workspaceId: string,
      provider: IntegrationProvider,
      callback: IntegrationCallbackRequest,
    ): Promise<IntegrationCallbackResult> {
      // Phase 1: no I/O but the workspace check.
      const scope = await scopeOf(context, workspaceId);
      const vendor = vendorFor(provider);
      const check = verifyConnectState(callback.state, stateKey, {
        ...scope,
        userId: context.userId,
        provider,
        now: now(),
      });
      if (check.kind === 'invalid') throw new IntegrationLinkInvalidError();
      // Only a state that named a page carries one back, so a web that
      // never asks for one never meets the field.
      const returnField =
        check.returnTo === undefined ? {} : { returnTo: check.returnTo };

      // Phase 2: the vendor, with no transaction open.
      const outcome = await connectAtVendor(vendor, {
        ...(callback.code === undefined ? {} : { code: callback.code }),
        ...(callback.installationId === undefined
          ? {}
          : { installationId: callback.installationId }),
        ...(callback.setupAction === undefined
          ? {}
          : { setupAction: callback.setupAction }),
        redirectUri: redirectUri(provider),
      });
      switch (outcome.kind) {
        case 'awaiting_owner_approval':
          return {
            result: 'awaiting_owner_approval',
            provider,
            ...returnField,
          };
        case 'code_refused':
          throw new IntegrationLinkInvalidError();
        case 'installation_not_accessible':
          throw new GithubInstallationNotAccessibleError();
        case 'connected':
          break;
      }

      // Phase 3: one short transaction. Two Admins finishing a workspace's
      // first connect to a vendor together both find no row to lock; the
      // second insert then meets a unique index, and its write runs once
      // more: the same vendor account is renewed, another one refused.
      const write = () =>
        database.transaction().execute(async (tx) => {
          const locked = await lockedScope(tx, context, workspaceId);
          const changedAt = now();
          const live = await lockLiveAccount(tx, {
            provider,
            externalId: outcome.externalId,
          });
          if (
            live &&
            (live.org_id !== locked.orgId ||
              live.workspace_id !== locked.workspaceId)
          ) {
            throw new IntegrationAccountTakenError();
          }
          if (
            !live &&
            (await findLiveWorkspaceConnection(tx, {
              orgId: locked.orgId,
              workspaceId: locked.workspaceId,
              provider,
            }))
          ) {
            throw new IntegrationAlreadyConnectedError();
          }
          const id = live?.id ?? (await newConnectionId(tx));
          const tokens = encryptedTokens(outcome.credentials, tokenKey, id);
          if (live) {
            await renewConnection(tx, {
              orgId: locked.orgId,
              workspaceId: locked.workspaceId,
              connectionId: id,
              externalName: outcome.externalName,
              tokens,
              now: changedAt,
            });
          } else {
            await insertConnection(tx, {
              id,
              orgId: locked.orgId,
              workspaceId: locked.workspaceId,
              provider,
              externalId: outcome.externalId,
              externalName: outcome.externalName,
              tokens,
              status: outcome.paused ? 'paused' : 'connected',
              createdBy: locked.admin.userId,
              now: changedAt,
            });
          }
          await audits.append(tx, {
            orgId: locked.orgId,
            attribution: locked.admin.attribution,
            action: 'integration_connect',
            resourceType: INTEGRATION_RESOURCE,
            resourceId: id,
            metadata: { provider, renewed: live !== undefined },
            correlationId: null,
          });
          return id;
        });
      const connectionId = await write().catch((error: unknown) => {
        if (isLiveConnectionConflict(error)) return write();
        throw error;
      });
      if (provider === 'github') {
        // After the commit, so the run finds the connection. The connection
        // stands whether or not Inngest accepts the hand-off; a lost one is
        // reported, as a workspace deletion integrations were not told of is.
        try {
          const { acceptedEventId } =
            await brandVault.publisher.connectionCompleted(scope);
          if (!acceptedEventId) {
            brandVault.reportFailure(
              new ConnectionResearchNotRequestedError(scope, {
                cause: 'Inngest returned no event id',
              }),
            );
          }
        } catch (error: unknown) {
          brandVault.reportFailure(
            new ConnectionResearchNotRequestedError(scope, { cause: error }),
          );
        }
      }
      return {
        result: 'connected',
        connection: await listed(scope, connectionId),
        ...returnField,
      };
    },

    async disconnect(
      context: OrganizationAdminContext,
      workspaceId: string,
      connectionId: string,
    ): Promise<IntegrationConnection> {
      const scope = await scopeOf(context, workspaceId);
      const row = await findConnectionWithCredentials(database, {
        ...scope,
        connectionId,
      });
      if (!row) throw recordNotFound('integration');
      // A second click on an ended connection is not an error.
      if (row.status === 'disconnected') return listed(scope, connectionId);
      const vendor = vendorFor(row.provider);

      // The vendor first, with no transaction open: if this fails the row
      // stays connected, so the page never says "disconnected" while the app
      // still has access.
      await removeAtVendor(vendor, storedConnection(row, tokenKey));

      await database.transaction().execute(async (tx) => {
        const locked = await lockedScope(tx, context, workspaceId);
        const ended = await endConnection(tx, {
          orgId: locked.orgId,
          workspaceId: locked.workspaceId,
          connectionId,
          // Only while the row still holds the tokens just removed at the
          // vendor: another Admin's reconnect meanwhile gave it fresh ones,
          // and those must not be erased.
          checkedTokens: {
            accessToken: row.access_token,
            refreshToken: row.refresh_token,
          },
          lifecycle: buildStatusChange({
            status: 'disconnected',
            changedBy: locked.admin.userId,
            now: now(),
          }),
          endedByReason: 'admin',
        });
        // A vendor notice ended it, or another Admin reconnected it, while
        // the vendor was called: it stays as that left it.
        if (!ended) return;
        await audits.append(tx, {
          orgId: locked.orgId,
          attribution: locked.admin.attribution,
          action: 'integration_disconnect',
          resourceType: INTEGRATION_RESOURCE,
          resourceId: connectionId,
          metadata: { provider: row.provider },
          correlationId: null,
        });
      });
      return listed(scope, connectionId);
    },
  };
}

export type IntegrationService = ReturnType<typeof createIntegrationService>;

export class ConnectionResearchNotRequestedError extends Error {
  override readonly name = 'ConnectionResearchNotRequestedError';

  constructor(
    readonly scope: WorkspaceScope,
    options: { cause: unknown },
  ) {
    super(
      'Asking the Brand Vault to read a new GitHub connection failed: its GitHub sources stay unread',
      options,
    );
  }
}

/** A unique index on live connections refused an insert. */
function isLiveConnectionConflict(error: unknown): boolean {
  return (
    isPostgreSqlError(error) &&
    error.code === '23505' &&
    (error.constraint === 'integration_connections_live_account_unique' ||
      error.constraint ===
        'integration_connections_live_workspace_provider_unique')
  );
}

/**
 * The vendor's failures, as answers the page reads: one a retry may fix is
 * "try again"; one it cannot is "the vendor refused". The vendor's own words
 * stay in the cause, for the logs and Sentry.
 */
async function connectAtVendor(
  vendor: IntegrationVendor,
  callback: Parameters<IntegrationVendor['completeConnect']>[0],
): Promise<VendorConnectOutcome> {
  try {
    return await vendor.completeConnect(callback);
  } catch (error) {
    const name = vendorDisplayName(vendor.provider);
    if (error instanceof IntegrationConnectUnavailableError) {
      throw new RetryableThirdPartyError(`Couldn't reach ${name}. Try again.`, {
        cause: error,
      });
    }
    if (error instanceof IntegrationConnectRejectedError) {
      throw new TerminalThirdPartyError(
        `${name} refused to connect Agentrail. Start again from Integrations.`,
        { cause: error },
      );
    }
    throw error;
  }
}

export async function removeAtVendor(
  vendor: IntegrationVendor,
  connection: StoredVendorConnection,
): Promise<void> {
  try {
    await vendor.remove(connection);
  } catch (error) {
    const name = vendorDisplayName(vendor.provider);
    if (error instanceof IntegrationRemoveUnavailableError) {
      throw new RetryableThirdPartyError(`Couldn't reach ${name}. Try again.`, {
        cause: error,
      });
    }
    if (error instanceof IntegrationRemoveRejectedError) {
      throw new TerminalThirdPartyError(
        `${name} refused to remove Agentrail's app. Remove it in ${name}'s settings.`,
        { cause: error },
      );
    }
    throw error;
  }
}

export function encryptedTokens(
  credentials: Extract<
    VendorConnectOutcome,
    { kind: 'connected' }
  >['credentials'],
  key: Buffer,
  connectionId: string,
): StoredTokens {
  return {
    accessToken:
      credentials.accessToken === undefined
        ? null
        : encryptToken(credentials.accessToken, key, connectionId),
    refreshToken:
      credentials.refreshToken === undefined
        ? null
        : encryptToken(credentials.refreshToken, key, connectionId),
    accessTokenExpiresAt: credentials.accessTokenExpiresAt ?? null,
  };
}

export function storedConnection(
  row: {
    id: string;
    external_id: string;
    access_token: string | null;
    refresh_token: string | null;
    access_token_expires_at: Date | null;
  },
  key: Buffer,
): StoredVendorConnection {
  return {
    externalId: row.external_id,
    credentials: {
      ...(row.access_token === null
        ? {}
        : { accessToken: decryptToken(row.access_token, key, row.id) }),
      ...(row.refresh_token === null
        ? {}
        : { refreshToken: decryptToken(row.refresh_token, key, row.id) }),
      ...(row.access_token_expires_at === null
        ? {}
        : { accessTokenExpiresAt: row.access_token_expires_at }),
    },
  };
}

function toConnection(
  row: Awaited<ReturnType<typeof listWorkspaceConnections>>[number],
): IntegrationConnection {
  return {
    id: row.id,
    provider: row.provider,
    accountName: row.external_name,
    status: row.status,
  };
}

/** Slack's channel list, its failures as answers the page reads. */
async function listSlackChannels(
  slack: SlackMessenger,
  token: string,
): Promise<SlackChannelEntry[]> {
  try {
    return await slack.listChannels(token);
  } catch (error) {
    if (error instanceof IntegrationReadUnavailableError) {
      throw new RetryableThirdPartyError("Couldn't reach Slack. Try again.", {
        cause: error,
      });
    }
    if (error instanceof IntegrationReadRejectedError) {
      throw new TerminalThirdPartyError(
        'Slack refused to list its channels. Reconnect Slack from Integrations.',
        { cause: error },
      );
    }
    throw error;
  }
}
