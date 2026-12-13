import { z } from 'zod';

import type {
  IntegrationVendor,
  RawWebhook,
  VerifiedWebhook,
} from '../../ports/integration-vendor.js';
import {
  headerValue,
  hmacHexMatches,
  parseVendorAnswer,
  parseVendorJson,
  readVendorBody,
  vendorFailure,
  vendorFetch,
  type VendorRequestContext,
} from './vendor-http.js';

/**
 * Linear through OAuth 2.0 as the app (`actor=app`) and its GraphQL API, with
 * `fetch` (https://linear.app/developers/oauth-2-0-authentication). The access
 * token lasts 24 hours and comes with a refresh token; renewing is built by
 * the first feature that calls Linear.
 */
export interface LinearIntegrationConfig {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly webhookSecret: string;
  readonly requestTimeoutMs: number;
  /** Overridden only to point at a local server in tests. */
  readonly apiBaseUrl?: string;
}

const AUTHORIZE = 'https://linear.app/oauth/authorize';
const API = 'https://api.linear.app/';
const SCOPES = 'read,issues:create';
/** Linear asks receivers to refuse a delivery older than a minute. */
const WEBHOOK_TOLERANCE_MS = 60 * 1000;

const errorAnswerSchema = z.looseObject({ error: z.string().optional() });
const tokenAnswerSchema = z.looseObject({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number().int().positive(),
});
const organizationAnswerSchema = z.looseObject({
  data: z.object({
    organization: z.object({ id: z.string().min(1), name: z.string().min(1) }),
  }),
});
const viewerAnswerSchema = z.looseObject({
  data: z.object({ viewer: z.object({ id: z.string().min(1) }) }),
});
const webhookSchema = z.looseObject({
  type: z.string(),
  action: z.string(),
  organizationId: z.string().optional(),
  webhookId: z.string().optional(),
  createdAt: z.string().optional(),
  webhookTimestamp: z.number(),
});

export function createLinearIntegration(
  config: LinearIntegrationConfig,
): IntegrationVendor {
  const api = (path: string) => new URL(path, config.apiBaseUrl ?? API);
  const context = (
    operation: VendorRequestContext['operation'],
    doing: string,
  ): VendorRequestContext => ({
    provider: 'linear',
    operation,
    doing,
    timeoutMs: config.requestTimeoutMs,
  });

  return {
    provider: 'linear',

    connectLink({ state, redirectUri }) {
      const url = new URL(AUTHORIZE);
      url.searchParams.set('client_id', config.clientId);
      url.searchParams.set('redirect_uri', redirectUri);
      url.searchParams.set('response_type', 'code');
      url.searchParams.set('scope', SCOPES);
      url.searchParams.set('state', state);
      url.searchParams.set('actor', 'app');
      url.searchParams.set('prompt', 'consent');
      return url.toString();
    },

    async completeConnect({ code, redirectUri }) {
      if (code === undefined) return { kind: 'code_refused' };
      const exchange = context('connect', 'Exchanging the Linear connect code');
      const now = Date.now();
      const tokenResponse = await vendorFetch(exchange, api('oauth/token'), {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          redirect_uri: redirectUri,
          client_id: config.clientId,
          client_secret: config.clientSecret,
          grant_type: 'authorization_code',
        }),
      });
      const tokenBody = parseVendorJson(
        await readVendorBody(exchange, tokenResponse),
      );
      if (!tokenResponse.ok) {
        const said = errorAnswerSchema.safeParse(tokenBody).data?.error;
        // Linear answers an expired, used or foreign code as OAuth's
        // `invalid_grant`.
        if (tokenResponse.status === 400 && said === 'invalid_grant') {
          return { kind: 'code_refused' };
        }
        throw vendorFailure(exchange, tokenResponse, said);
      }
      const tokens = parseVendorAnswer(
        exchange,
        tokenResponse,
        tokenAnswerSchema,
        tokenBody,
      );

      const read = context('connect', 'Reading the connected Linear workspace');
      const orgResponse = await vendorFetch(read, api('graphql'), {
        method: 'POST',
        headers: {
          authorization: `Bearer ${tokens.access_token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ query: '{ organization { id name } }' }),
      });
      const orgBody = parseVendorJson(await readVendorBody(read, orgResponse));
      if (!orgResponse.ok) {
        throw vendorFailure(read, orgResponse, undefined);
      }
      const { organization } = parseVendorAnswer(
        read,
        orgResponse,
        organizationAnswerSchema,
        orgBody,
      ).data;
      return {
        kind: 'connected',
        externalId: organization.id,
        externalName: organization.name,
        paused: false,
        credentials: {
          accessToken: tokens.access_token,
          refreshToken: tokens.refresh_token,
          accessTokenExpiresAt: new Date(now + tokens.expires_in * 1000),
        },
      };
    },

    async remove({ credentials }) {
      const call = context('remove', 'Removing the Agentrail app from Linear');
      // The refresh token, so an expired access token never blocks the revoke.
      const token = credentials.refreshToken ?? credentials.accessToken;
      if (token === undefined) return 'already_gone';
      const response = await vendorFetch(call, api('oauth/revoke'), {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          token,
          token_type_hint:
            credentials.refreshToken === undefined
              ? 'access_token'
              : 'refresh_token',
        }),
      });
      const body = parseVendorJson(await readVendorBody(call, response));
      if (response.ok) return 'removed';
      // Linear: 400 is "could not be revoked", for one already revoked.
      if (response.status === 400) return 'already_gone';
      throw vendorFailure(
        call,
        response,
        errorAnswerSchema.safeParse(body).data?.error,
      );
    },

    /**
     * The access token while it lasts; past it, the refresh token. Linear
     * answers a revoked access token 401 and a revoked refresh token
     * `invalid_grant`, which both mean the authorization is gone. A refresh
     * returns a new pair, which the caller stores.
     */
    async checkAccess({ credentials }) {
      const call = context('check', "Checking Agentrail's access to Linear");
      const { accessToken, refreshToken, accessTokenExpiresAt } = credentials;
      if (
        accessToken !== undefined &&
        accessTokenExpiresAt !== undefined &&
        accessTokenExpiresAt.getTime() > Date.now()
      ) {
        const response = await vendorFetch(call, api('graphql'), {
          method: 'POST',
          headers: {
            authorization: `Bearer ${accessToken}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ query: '{ viewer { id } }' }),
        });
        const body = parseVendorJson(await readVendorBody(call, response));
        if (response.ok) {
          // A GraphQL reply can be 200 with `errors` and no viewer: the
          // operation's rejection, not working access.
          parseVendorAnswer(call, response, viewerAnswerSchema, body);
          return { state: 'live' };
        }
        if (response.status !== 401) {
          throw vendorFailure(call, response, undefined);
        }
      }
      if (refreshToken === undefined) return { state: 'gone' };
      const now = Date.now();
      const response = await vendorFetch(call, api('oauth/token'), {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
          client_id: config.clientId,
          client_secret: config.clientSecret,
        }),
      });
      const body = parseVendorJson(await readVendorBody(call, response));
      if (!response.ok) {
        const said = errorAnswerSchema.safeParse(body).data?.error;
        if (response.status === 400 && said === 'invalid_grant') {
          return { state: 'gone' };
        }
        throw vendorFailure(call, response, said);
      }
      const tokens = parseVendorAnswer(call, response, tokenAnswerSchema, body);
      return {
        state: 'live',
        renewed: {
          accessToken: tokens.access_token,
          refreshToken: tokens.refresh_token,
          accessTokenExpiresAt: new Date(now + tokens.expires_in * 1000),
        },
      };
    },

    verifyWebhook(webhook: RawWebhook): VerifiedWebhook {
      const signature = headerValue(webhook.headers, 'linear-signature');
      if (
        signature === undefined ||
        !hmacHexMatches(config.webhookSecret, webhook.body, signature)
      ) {
        return { kind: 'invalid' };
      }
      const parsed = webhookSchema.safeParse(parseVendorJson(webhook.body));
      if (!parsed.success) return { kind: 'invalid' };
      const event = parsed.data;
      const age = Math.abs(webhook.now.getTime() - event.webhookTimestamp);
      if (age > WEBHOOK_TOLERANCE_MS) return { kind: 'invalid' };
      if (
        event.type !== 'OAuthApp' ||
        event.action !== 'revoked' ||
        event.organizationId === undefined ||
        event.webhookId === undefined ||
        event.createdAt === undefined
      ) {
        return { kind: 'ignored' };
      }
      return {
        kind: 'notice',
        deliveryId: `${event.webhookId}:${event.createdAt}`,
        externalId: event.organizationId,
      };
    },
  };
}
