import {
  errors,
  type Provider,
  type TokenEndpointGrantContext,
} from 'oidc-provider';

import {
  type OrganizationSwitchPolicy,
  SwitchRefusedError,
} from '../../ports/connected-app-auth-server.js';
import {
  ACCESS_TOKEN_SECONDS,
  accountIdOf,
  accountOf,
  MCP_SCOPE,
} from './account.js';

/**
 * The CLI's organization switch: the OAuth token exchange
 * (RFC 8693), from the CLI's refresh token in one organization to a sign-in
 * in another of the same person's, with no browser. Each organization the
 * CLI uses is its own grant, so its own authorization.
 */

export const TOKEN_EXCHANGE_GRANT =
  'urn:ietf:params:oauth:grant-type:token-exchange';
const REFRESH_TOKEN_TYPE = 'urn:ietf:params:oauth:token-type:refresh_token';
const ACCESS_TOKEN_TYPE = 'urn:ietf:params:oauth:token-type:access_token';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const PARAMETERS = [
  'subject_token',
  'subject_token_type',
  'organization',
  'resource',
] as const;

interface SwitchParameters {
  subject_token?: unknown;
  subject_token_type?: unknown;
  organization?: unknown;
}

/** What a resource server is to the library: `getResourceServerInfo`'s answer. */
export interface ResourceServerInfo {
  readonly scope: string;
  readonly audience: string;
  readonly accessTokenTTL: number;
  readonly accessTokenFormat: 'opaque';
}

type ResourceServerConstructor = new (
  identifier: string,
  info: ResourceServerInfo,
) => NonNullable<InstanceType<Provider['AccessToken']>['resourceServer']>;

export interface OrganizationSwitchOptions {
  readonly cliClientId: string;
  readonly resources: ReadonlySet<string>;
  /** The library resolves `resource` only for its own grants. */
  readonly resourceServerInfo: (resource: string) => ResourceServerInfo;
  readonly switchPolicy: OrganizationSwitchPolicy;
  /** Ends everything under a grant, as the library's own revoke does. */
  readonly destroyGrant: (grantId: string) => Promise<void>;
}

function stringParameter(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

export function registerOrganizationSwitch(
  provider: Provider,
  options: OrganizationSwitchOptions,
): void {
  provider.registerGrantType(
    TOKEN_EXCHANGE_GRANT,
    async (ctx: TokenEndpointGrantContext<SwitchParameters>) => {
      const { client, params } = ctx.oidc;
      // Registration already refuses this grant to any other client; this
      // holds if that ever changes.
      if (client.clientId !== options.cliClientId) {
        throw new errors.UnauthorizedClient(
          'only the Agentrail CLI may switch organization',
        );
      }
      if (params.subject_token_type !== REFRESH_TOKEN_TYPE) {
        throw new errors.InvalidRequest(
          `subject_token_type must be ${REFRESH_TOKEN_TYPE}`,
        );
      }
      const subject = stringParameter(params.subject_token);
      const organization = stringParameter(params.organization);
      const resource = stringParameter(params.resource);
      if (
        subject === undefined ||
        organization === undefined ||
        resource === undefined
      ) {
        throw new errors.InvalidRequest(
          'subject_token, organization and resource are required',
        );
      }
      if (!options.resources.has(resource)) {
        throw new errors.InvalidTarget();
      }
      // Checked here, never left for the database to refuse.
      if (!UUID.test(organization)) {
        throw new errors.CustomOIDCProviderError(
          'invalid_request',
          'organization must be an Agentrail organization id. Run agentrail org use to see yours.',
        );
      }
      // As the library's refresh grant builds one (actions/grants/refresh_token.js).
      const { ResourceServer } = provider as unknown as {
        ResourceServer: ResourceServerConstructor;
      };
      const resourceServer = new ResourceServer(
        resource,
        options.resourceServerInfo(resource),
      );

      const refreshToken = await provider.RefreshToken.find(subject, {
        ignoreExpiration: true,
      });
      if (
        refreshToken === undefined ||
        refreshToken.clientId !== client.clientId ||
        refreshToken.isExpired ||
        refreshToken.grantId === undefined
      ) {
        throw new errors.InvalidGrant('refresh token not found');
      }
      ctx.oidc.entity('RefreshToken', refreshToken);
      // A used token presented here is a reused one, as on a refresh: its
      // whole grant ends (actions/grants/refresh_token.js).
      if (refreshToken.consumed) {
        await Promise.all([
          refreshToken.destroy(),
          options.destroyGrant(refreshToken.grantId),
        ]);
        provider.emit('grant.revoked', ctx, refreshToken.grantId);
        throw new errors.InvalidGrant('refresh token already used');
      }

      // Only a sign-in a person approved may switch, never one a switch made:
      // otherwise A to B and back to A would start a second sign-in in A that
      // the first one's reuse detection never sees. The CLI switches back
      // with the sign-in it already keeps for that organization.
      if (refreshToken.gty?.includes(TOKEN_EXCHANGE_GRANT) === true) {
        throw new errors.CustomOIDCProviderError(
          'invalid_grant',
          'This sign-in came from switching organization. Switch from the organization you signed in to, or run agentrail login.',
        );
      }

      const account = accountOf(refreshToken.accountId);
      let externalAuthOrgId: string;
      try {
        await options.switchPolicy.requireConnected({
          account,
          grantId: refreshToken.grantId,
        });
        externalAuthOrgId = await options.switchPolicy.externalAuthOrgIdFor({
          account,
          orgId: organization,
        });
      } catch (error) {
        // The CLI shows the description: the library keeps an
        // InvalidGrant's own detail to itself.
        if (error instanceof SwitchRefusedError) {
          throw new errors.CustomOIDCProviderError(
            'invalid_grant',
            error.message,
          );
        }
        throw error;
      }
      // A second chain in the same organization would escape the first
      // one's reuse detection.
      if (externalAuthOrgId === account.externalAuthOrgId) {
        throw new errors.CustomOIDCProviderError(
          'invalid_request',
          'The CLI already acts in that organization.',
        );
      }

      const accountId = accountIdOf({
        externalAuthUserId: account.externalAuthUserId,
        externalAuthOrgId,
      });
      const grant = new provider.Grant({
        accountId,
        clientId: client.clientId,
      });
      grant.addResourceScope(resource, MCP_SCOPE);
      grant.addOIDCScope(`${MCP_SCOPE} offline_access`);
      const grantId = await grant.save();

      const accessToken = new provider.AccessToken({
        accountId,
        client,
        grantId,
        gty: TOKEN_EXCHANGE_GRANT,
        scope: MCP_SCOPE,
      });
      accessToken.resourceServer = resourceServer;
      const accessTokenValue = await accessToken.save();

      // The year from the first approval bounds every sign-in grown from it.
      const next = new provider.RefreshToken({
        accountId,
        client,
        grantId,
        gty: TOKEN_EXCHANGE_GRANT,
        iiat: refreshToken.iiat ?? refreshToken.iat,
        resource,
        rotations: 0,
        scope: `${MCP_SCOPE} offline_access`,
      });
      const refreshTokenValue = await next.save();

      ctx.body = {
        access_token: accessTokenValue,
        issued_token_type: ACCESS_TOKEN_TYPE,
        token_type: 'Bearer',
        expires_in: ACCESS_TOKEN_SECONDS,
        refresh_token: refreshTokenValue,
        scope: MCP_SCOPE,
      };
    },
    [...PARAMETERS],
  );
}
