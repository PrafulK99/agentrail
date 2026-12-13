import type { IncomingMessage, ServerResponse } from 'node:http';

import Provider, {
  errors,
  type Configuration,
  type JWK,
  type KoaContextWithOIDC,
} from 'oidc-provider';

import {
  DEVICE_CODE_GRANT,
  MCP_SCOPE,
  SIGN_IN_ROUTES,
  type ConnectedAppAccessToken,
  type ConnectedAppAuthRecordStore,
  type ConnectedAppAuthServer,
  type FinishResult,
  type GrantRevoked,
  type OrganizationSwitchPolicy,
  type PendingSignIn,
} from '../../ports/connected-app-auth-server.js';
import { ACCESS_TOKEN_SECONDS, accountIdOf, accountOf } from './account.js';
import {
  registerOrganizationSwitch,
  TOKEN_EXCHANGE_GRANT,
} from './exchange.js';
import {
  errorDocument,
  errorPage,
  successPage,
  userCodeConfirmPage,
  userCodeInputPage,
} from './pages.js';
import { createFetchBudget } from './fetch-budget.js';
import { sha256, storageAdapter } from './storage.js';

/**
 * Agentrail's own OAuth authorization server for MCP hosts and the CLI,
 * built on `oidc-provider`. The
 * only file that imports the library's server.
 */

const GRANTABLE_SCOPES: ReadonlySet<string> = new Set([
  MCP_SCOPE,
  'offline_access',
  'openid',
]);
const REGISTRABLE_GRANTS: ReadonlySet<string> = new Set([
  'authorization_code',
  'refresh_token',
]);
const REGISTRABLE_DEVICE_GRANTS: ReadonlySet<string> = new Set([
  ...REGISTRABLE_GRANTS,
  DEVICE_CODE_GRANT,
]);
/** A document read once is cached, so only failing fetches come near this. */
const METADATA_FETCHES_PER_HOST_PER_MINUTE = 30;
const REFRESH_TOKEN_IDLE_SECONDS = 30 * 24 * 60 * 60;
const SIGN_IN_LIFETIME_SECONDS = 365 * 24 * 60 * 60;
/** As long as a pending sign-in: its finish needs the session it started in. */
const SESSION_SECONDS = 60 * 60;

export interface ConnectedAppAuthServerConfig {
  /** The full MCP server's URL; its origin is the issuer. */
  readonly resource: string;
  readonly readOnlyResource: string;
  /** The CLI's client ID in this environment, which it has always had. */
  readonly cliClientId: string;
  /**
   * A self-registered public client may also use the device flow, as a CLI
   * pointed at this server registers itself. On for Core's own sign-in; the
   * hosted product's registered clients keep the browser sign-in alone.
   */
  readonly registeredDeviceClients?: boolean;
  readonly signingKey: JWK;
  /** The first signs; the rest still verify. */
  readonly cookieKeys: readonly string[];
  readonly store: ConnectedAppAuthRecordStore;
  readonly switchPolicy: OrganizationSwitchPolicy;
  readonly onGrantRevoked: (event: GrantRevoked) => Promise<void>;
  /** A failure of the library's own, logged with `{ err }` and reported. */
  readonly onServerError: (error: unknown) => void;
  readonly now: () => Date;
}

function resourceOf(value: unknown, fallback: string): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
  return fallback;
}

/** The library would fetch a client's metadata document unprotected. */
export class FetchProtectionUnavailableError extends Error {
  override readonly name = 'FetchProtectionUnavailableError';
  constructor() {
    super(
      "Node's fetch dispatcher is missing, so the sign-in server cannot protect its fetches of client metadata documents from private addresses",
    );
  }
}

/**
 * The library builds its protection of metadata-document fetches on Node's own
 * fetch dispatcher, and when it finds none it only warns and fetches
 * unprotected (lib/helpers/fetch_request.js). The API refuses to start
 * instead.
 */
export function requireFetchProtection(global: object = globalThis): void {
  // Reading Response is what makes Node load its fetch, and its dispatcher.
  void Response;
  const dispatcher: unknown =
    Reflect.get(global, Symbol.for('undici.globalDispatcher.2')) ??
    Reflect.get(global, Symbol.for('undici.globalDispatcher.1'));
  const agent = (dispatcher as { constructor?: unknown } | undefined)
    ?.constructor;
  if (typeof agent !== 'function') throw new FetchProtectionUnavailableError();
}

export function createConnectedAppAuthServer(
  config: ConnectedAppAuthServerConfig,
): ConnectedAppAuthServer {
  const resourceUrl = new URL(config.resource);
  const issuer = resourceUrl.origin;
  // Core's default resource can use HTTP on its validated loopback web origin.
  const secureCookies = resourceUrl.protocol === 'https:';
  const fetchBudget = createFetchBudget({
    perMinute: METADATA_FETCHES_PER_HOST_PER_MINUTE,
    now: () => config.now().getTime(),
  });
  const resources = new Set([config.resource, config.readOnlyResource]);
  const resourceServerInfo = (audience: string) => ({
    scope: MCP_SCOPE,
    audience,
    accessTokenTTL: ACCESS_TOKEN_SECONDS,
    accessTokenFormat: 'opaque' as const,
  });
  const configuration: Configuration = {
    adapter: storageAdapter(config.store, config.now),
    clients: [
      {
        client_id: config.cliClientId,
        client_name: 'Agentrail CLI',
        token_endpoint_auth_method: 'none',
        grant_types: [DEVICE_CODE_GRANT, 'refresh_token', TOKEN_EXCHANGE_GRANT],
        response_types: [],
        redirect_uris: [],
        id_token_signed_response_alg: 'ES256',
      },
    ],
    clientDefaults: {
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      id_token_signed_response_alg: 'ES256',
      // A loopback redirect then matches on any port, which Claude Code and
      // Codex pick per sign-in; https stays exact, and plain http to any
      // other host is refused.
      application_type: 'native',
    },
    // A self-registered client may use the browser sign-in and refresh only;
    // the organization switch is the CLI's alone, whoever describes it.
    extraClientMetadata: {
      properties: ['agentrail_grant_policy'],
      validator(ctx, key, value, metadata) {
        if (key !== 'agentrail_grant_policy') return;
        if (value !== undefined) {
          throw new errors.InvalidClientMetadata(
            'agentrail_grant_policy is not client metadata',
          );
        }
        const grants = metadata.grant_types ?? [];
        if (metadata.client_id === config.cliClientId) return;
        if (grants.includes(TOKEN_EXCHANGE_GRANT)) {
          throw new errors.InvalidClientMetadata(
            'the token exchange grant is not available to this client',
          );
        }
        const registering = ctx?.oidc.route === 'registration';
        if (!registering) return;
        const registrable = config.registeredDeviceClients
          ? REGISTRABLE_DEVICE_GRANTS
          : REGISTRABLE_GRANTS;
        if (grants.some((grant) => !registrable.has(grant))) {
          throw new errors.InvalidClientMetadata(
            config.registeredDeviceClients
              ? 'a registered client may use only the authorization_code, device_code and refresh_token grants'
              : 'a registered client may use only the authorization_code and refresh_token grants',
          );
        }
        // The device flow has no redirect to bind a code to: only a public
        // client, which holds no secret to lose, may register for it.
        if (
          grants.includes(DEVICE_CODE_GRANT) &&
          metadata.token_endpoint_auth_method !== 'none'
        ) {
          throw new errors.InvalidClientMetadata(
            'a client registered for the device flow must be public (token_endpoint_auth_method none)',
          );
        }
      },
    },
    cookies: {
      keys: [...config.cookieKeys],
      long: { secure: secureCookies, signed: true },
      short: { secure: secureCookies, signed: true },
    },
    jwks: { keys: [config.signingKey] },
    routes: { ...SIGN_IN_ROUTES },
    scopes: [MCP_SCOPE, 'offline_access'],
    pkce: { required: () => true },
    features: {
      devInteractions: { enabled: false },
      deviceFlow: {
        enabled: true,
        userCodeInputSource: userCodeInputPage,
        userCodeConfirmSource: userCodeConfirmPage,
        successSource: successPage,
      },
      registration: {
        enabled: true,
        initialAccessToken: false,
        issueRegistrationAccessToken: false,
      },
      clientIdMetadataDocument: {
        enabled: true,
        ack: 'draft-03',
        // The longest client ID a connected-apps row holds; the library's
        // own protection covers the address it fetches from.
        allowFetch: (_ctx, clientId) => {
          const url = URL.parse(clientId);
          return (
            url !== null &&
            clientId.length <= 255 &&
            fetchBudget.allow(url.host)
          );
        },
      },
      resourceIndicators: {
        enabled: true,
        // WorkOS's behaviour today: the full server is the default resource.
        defaultResource: () => config.resource,
        useGrantedResource: () => true,
        getResourceServerInfo: (_ctx, resourceIndicator) => {
          if (!resources.has(resourceIndicator)) {
            throw new errors.InvalidTarget();
          }
          return resourceServerInfo(resourceIndicator);
        },
      },
      revocation: { enabled: true },
      userinfo: { enabled: false },
      introspection: { enabled: false },
      rpInitiatedLogout: { enabled: false },
      dPoP: { enabled: false },
      clientCredentials: { enabled: false },
      backchannelLogout: { enabled: false },
      ciba: { enabled: false },
      pushedAuthorizationRequests: { enabled: false },
    },
    issueRefreshToken: (_ctx, client) =>
      client.grantTypeAllowed('refresh_token'),
    rotateRefreshToken: () => true,
    // Codes and tokens never end with the library's own short session.
    expiresWithSession: () => false,
    revokeGrantPolicy: () => true,
    ttl: {
      AccessToken: ACCESS_TOKEN_SECONDS,
      AuthorizationCode: 60,
      DeviceCode: 600,
      Interaction: 60 * 60,
      Session: SESSION_SECONDS,
      Grant: SIGN_IN_LIFETIME_SECONDS,
      RefreshToken: (ctx, token) => {
        const started = token.iiat ?? token.iat;
        const left =
          started +
          SIGN_IN_LIFETIME_SECONDS -
          Math.floor(config.now().getTime() / 1_000);
        return Math.max(1, Math.min(REFRESH_TOKEN_IDLE_SECONDS, left));
      },
    },
    // Only the approval's own grant is ever issued from, never one the
    // library's session remembers.
    loadExistingGrant: async (ctx) => {
      const grantId = ctx.oidc.result?.consent?.grantId;
      return grantId === undefined
        ? undefined
        : ctx.oidc.provider.Grant.find(grantId);
    },
    findAccount: (_ctx, id) => {
      accountOf(id);
      return { accountId: id, claims: () => ({ sub: id }) };
    },
    interactions: {
      url: (_ctx, interaction) => `/oauth/interaction/${interaction.uid}`,
    },
    clientBasedCORS: () => true,
    renderError: errorPage,
  };

  const provider = new Provider(issuer, configuration);
  provider.proxy = true;
  provider.maxIpsCount = 1;
  requireFetchProtection();
  registerOrganizationSwitch(provider, {
    cliClientId: config.cliClientId,
    resources,
    resourceServerInfo,
    switchPolicy: config.switchPolicy,
    destroyGrant: (grantId) => config.store.destroyGrant(grantId),
  });

  provider.on('server_error', (_ctx: KoaContextWithOIDC, error: unknown) => {
    config.onServerError(error);
  });
  provider.on('grant.revoked', (ctx: KoaContextWithOIDC, grantId: string) => {
    const event = revokedOf(ctx, grantId);
    // The library does not wait for its listeners: a failure is ours to log.
    if (event !== undefined)
      void config.onGrantRevoked(event).catch(config.onServerError);
  });
  // The library's session never stands for a sign-in here: every sign-in is
  // the web app's. Once a sign-in has issued what it was for, the account
  // comes off the session again, so a sign-in started in this browser later,
  // or at the same time, never meets an account it did not start with.
  provider.on('authorization.success', (ctx: KoaContextWithOIDC) => {
    const session = ctx.oidc.session;
    if (session?.accountId === undefined) return;
    // The library's session refuses an empty account but not its removal;
    // the session itself stays, as a sign-in started in it needs it to.
    Reflect.deleteProperty(session, 'accountId');
    session.authorizations = {};
  });
  // A self-registered client in use stays; one nobody uses expires.
  provider.on('grant.success', (ctx: KoaContextWithOIDC) => {
    const client = ctx.oidc.client;
    if (client === undefined || client.clientId === config.cliClientId) return;
    void config.store
      .renewClient(sha256(client.clientId))
      .catch(config.onServerError);
  });

  function revokedOf(
    ctx: KoaContextWithOIDC,
    grantId: string,
  ): GrantRevoked | undefined {
    const entities = ctx.oidc.entities;
    const holder =
      entities.RefreshToken ??
      entities.AuthorizationCode ??
      entities.AccessToken;
    if (holder?.accountId === undefined) return undefined;
    const reason =
      ctx.oidc.route === 'revocation'
        ? 'revoked_by_app'
        : entities.AuthorizationCode !== undefined
          ? 'authorization_code_reused'
          : 'refresh_token_reused';
    return { grantId, account: accountOf(holder.accountId), reason };
  }

  const handler = provider.callback();

  return {
    issuer,
    cliClientId: config.cliClientId,
    async handle(request: IncomingMessage, response: ServerResponse) {
      await handler(request, response);
    },
    async interactionOf(request, response) {
      try {
        const details = await provider.interactionDetails(request, response);
        return { uid: details.uid };
      } catch (error) {
        if (error instanceof errors.SessionNotFound) return undefined;
        throw error;
      }
    },
    async finish(request, response, result: FinishResult) {
      const returnTo = await provider.interactionResult(
        request,
        response,
        result.kind === 'approved'
          ? {
              login: { accountId: accountIdOf(result.account) },
              consent: { grantId: result.grantId },
            }
          : {
              error: 'access_denied',
              error_description: 'The person declined to connect this app.',
            },
        { mergeWithLastSubmission: false },
      );
      return returnTo;
    },
    async pendingSignIn(uid): Promise<PendingSignIn | undefined> {
      const interaction = await provider.Interaction.find(uid);
      if (interaction === undefined) return undefined;
      const params = interaction.params;
      const clientId =
        typeof params.client_id === 'string' ? params.client_id : undefined;
      if (clientId === undefined) return undefined;
      const client = await provider.Client.find(clientId);
      const redirectUri =
        typeof params.redirect_uri === 'string'
          ? params.redirect_uri
          : undefined;
      const resource = resourceOf(params.resource, config.resource);
      let device: PendingSignIn['device'] = null;
      if (interaction.deviceCode !== undefined) {
        const code = await provider.DeviceCode.find(interaction.deviceCode);
        if (code?.userCode === undefined) return undefined;
        device = {
          userCode: `${code.userCode.slice(0, 4)}-${code.userCode.slice(4)}`,
        };
      }
      return {
        uid,
        clientId,
        clientName: client?.clientName,
        returnHost:
          redirectUri === undefined ? null : new URL(redirectUri).host,
        resource: resource === config.readOnlyResource ? 'read_only' : 'full',
        device,
        expiresAt: new Date(interaction.exp * 1_000),
      };
    },
    async grant({ uid, account }) {
      const interaction = await provider.Interaction.find(uid);
      if (interaction === undefined) {
        throw new errors.SessionNotFound(
          'the sign-in ended before it was approved',
        );
      }
      const params = interaction.params;
      const clientId = params.client_id as string;
      const grant = new provider.Grant({
        accountId: accountIdOf(account),
        clientId,
      });
      grant.addResourceScope(
        resourceOf(params.resource, config.resource),
        MCP_SCOPE,
      );
      // `mcp` is one of the library's own scopes as well as the servers', so
      // the grant carries it at both levels, or the library asks again.
      const requested =
        typeof params.scope === 'string' ? params.scope.split(' ') : [];
      grant.addOIDCScope(
        [
          ...new Set([
            MCP_SCOPE,
            ...requested.filter((scope) => GRANTABLE_SCOPES.has(scope)),
          ]),
        ].join(' '),
      );
      return grant.save();
    },
    async accessToken(token): Promise<ConnectedAppAccessToken | undefined> {
      const found = await provider.AccessToken.find(token);
      if (
        found === undefined ||
        found.clientId === undefined ||
        found.exp === undefined
      ) {
        return undefined;
      }
      const audience = typeof found.aud === 'string' ? found.aud : undefined;
      if (audience === undefined) return undefined;
      return {
        clientId: found.clientId,
        grantId: found.grantId,
        account: accountOf(found.accountId),
        audience,
        issuedAt: new Date(found.iat * 1_000),
        expiresAt: new Date(found.exp * 1_000),
      };
    },
    async clientName(clientId) {
      try {
        const client = await provider.Client.find(clientId);
        return client?.clientName;
      } catch (error) {
        // A metadata document that cannot be read or is invalid: the app
        // keeps no name, and its list entry shows its client ID.
        if (error instanceof errors.OIDCProviderError) return undefined;
        throw error;
      }
    },
    async revokeGrant(grantId) {
      await config.store.destroyGrant(grantId);
    },
    devicePoll(deviceCode) {
      return config.store.recordDevicePoll(sha256(deviceCode));
    },
    errorPage: errorDocument,
  };
}
