import { createHash } from 'node:crypto';

import type {
  FastifyPluginCallback,
  FastifyRequest,
  preHandlerAsyncHookHandler,
} from 'fastify';
import fastifyPlugin from 'fastify-plugin';

import type { ApiKeyPermission } from '@agentrail/contracts';

import {
  API_KEY_REFUSED,
  API_KEY_SECRET_PREFIX,
  apiKeyAccessContext,
  type ApiKeyAccessContext,
  type IdentityContext,
  type OrganizationAccessContext,
  type OrganizationAdminContext,
} from '../access/access-context-service.js';
import type { AccessContextService } from '../access/access-context-service.js';
import {
  AgentCredentialValidationUnavailableError,
  ApplicationError,
  AuthenticationError,
  AuthorizationError,
  TokenClaimsRefusedError,
} from '../errors/index.js';
import type { ConnectedAppAuthServer } from '../ports/connected-app-auth-server.js';
import type {
  ApiKeyPrincipal,
  AuthenticatedPrincipal,
  ConnectedAppPrincipal,
  ExternalAuthAgentCredentialValidator,
  ExternalAuthAccessTokenVerifier,
  TokenPresentation,
} from '../ports/external-auth-access-token.js';
import type { AgentCredentialSecurityFacts } from '../modules/agent-auth/service.js';
import { correlationOf } from './request-context.js';

declare module 'fastify' {
  interface FastifyContextConfig {
    /** Reject non-human credentials with 403 on explicitly human-only routes. */
    humanSessionRequired?: boolean;
  }

  interface FastifyRequest {
    principal: AuthenticatedPrincipal | null;
    identityContext: IdentityContext | null;
    organizationContext: OrganizationAccessContext | null;
    organizationAdminContext: OrganizationAdminContext | null;
    /** Set by `requireApiKey` alone; `principal` stays null for a key. */
    apiKeyContext: ApiKeyAccessContext | null;
  }

  interface FastifyInstance {
    requireAuthToken: preHandlerAsyncHookHandler;
    requireActiveIdentity: preHandlerAsyncHookHandler;
    requireHumanSession: preHandlerAsyncHookHandler;
    requireOrganizationMember: preHandlerAsyncHookHandler;
    requireOrganizationAdmin: preHandlerAsyncHookHandler;
    requireConnectedApp: preHandlerAsyncHookHandler;
    /**
     * The Customer API's only way in: a live workspace API key, with the
     * permission named when the route needs one.
     */
    requireApiKey: (
      permission?: ApiKeyPermission,
    ) => preHandlerAsyncHookHandler;
  }
}

/** How the Customer API finds a presented key and records its use. */
export interface ApiKeyAuthenticator {
  authenticate(secret: string): Promise<ApiKeyPrincipal | undefined>;
  touchLastUsed(principal: ApiKeyPrincipal): Promise<void>;
}

const API_KEY_REQUIRED =
  'Provide an Agentrail API key in one header: Authorization: Bearer <key>.';

/** A key was refused a route it has no permission for. */
export class InsufficientApiKeyScopeError extends ApplicationError {
  readonly code = 'INSUFFICIENT_SCOPE';
  readonly statusCode = 403;

  constructor(permission: ApiKeyPermission) {
    super(
      `This API key needs the ${permission} permission. Create a key that has it in your workspace settings.`,
    );
  }
}

interface AuthenticationPluginOptions {
  verifier: ExternalAuthAccessTokenVerifier;
  agentCredentialValidator?: ExternalAuthAgentCredentialValidator;
  agentCredentialSecurityFacts?: AgentCredentialSecurityFacts;
  accessContext: AccessContextService;
  /** Where Customer API keys are found; absent, every key is refused. */
  apiKeys?: ApiKeyAuthenticator;
  /** Reports a failure that must not change the response it followed. */
  reportFailure?: (error: Error) => void;
  /**
   * Agentrail's own sign-in server, where it issues connected apps' tokens: the MCP servers then
   * accept only its tokens, for exactly one of the two servers.
   */
  connectedAppTokens?: {
    server: Pick<ConnectedAppAuthServer, 'accessToken' | 'cliClientId'>;
    resource: string;
    readOnlyResource: string;
  };
}

const CONNECTED_APP_TOKEN_REFUSED =
  'This connected-app token is not valid or has ended. Connect the app again to continue.';

// Every malformed form gets the same answer: which one it was helps nobody
// sign in.
const BEARER_REQUIRED =
  'Sign in to continue. Send one header: Authorization: Bearer <token>.';

function extractBearerToken(rawHeaders: string[]): string {
  const values: string[] = [];
  for (let index = 0; index < rawHeaders.length; index += 2) {
    if (rawHeaders[index]?.toLowerCase() === 'authorization') {
      values.push(rawHeaders[index + 1] ?? '');
    }
  }
  if (values.length !== 1) {
    throw new AuthenticationError(BEARER_REQUIRED);
  }

  const match = /^Bearer ([^\s,]+)$/i.exec(values[0] ?? '');
  if (!match?.[1]) {
    throw new AuthenticationError(BEARER_REQUIRED);
  }
  return match[1];
}

/**
 * Reads a context a `preHandler` is required to have resolved.
 *
 * The decorated fields are nullable because Fastify decorates every request,
 * including routes with no authentication preHandler. These accessors turn
 * that into a checked read so route handlers never assert non-null, and so a
 * route wired without its preHandler fails as an authentication error instead
 * of dereferencing null.
 */
function requiredContext<T>(context: T | null): T {
  if (context === null) throw new AuthenticationError('Sign in to continue.');
  return context;
}

export function principalOf(request: FastifyRequest): AuthenticatedPrincipal {
  return requiredContext(request.principal);
}

/** The connected app `requireConnectedApp` admitted. */
export function connectedAppOf(request: FastifyRequest): ConnectedAppPrincipal {
  const principal = principalOf(request);
  if (principal.mode !== 'connected_app') {
    throw new AuthenticationError(
      'This needs a connected-app token. Use the token from your connected app.',
    );
  }
  return principal;
}

/** The request's single bearer credential, as authentication read it. */
export function bearerTokenOf(request: FastifyRequest): string {
  return extractBearerToken(request.raw.rawHeaders);
}

export function identityContextOf(request: FastifyRequest): IdentityContext {
  return requiredContext(request.identityContext);
}

export function organizationContextOf(
  request: FastifyRequest,
): OrganizationAccessContext {
  return requiredContext(request.organizationContext);
}

export function organizationAdminContextOf(
  request: FastifyRequest,
): OrganizationAdminContext {
  return requiredContext(request.organizationAdminContext);
}

/** The API key `requireApiKey` admitted. */
export function apiKeyContextOf(request: FastifyRequest): ApiKeyAccessContext {
  if (request.apiKeyContext === null) {
    throw new AuthenticationError(API_KEY_REQUIRED);
  }
  return request.apiKeyContext;
}

function humanSessionRefused(): AuthorizationError {
  return new AuthorizationError(
    'Only a person signed in to Agentrail can do this, not an agent or a connected app.',
  );
}

/**
 * An API key works with the Customer API alone: refused before
 * any verifier sees it, so it never reaches WorkOS or a token lookup.
 */
function refuseApiKey(credential: string): void {
  if (credential.startsWith(API_KEY_SECRET_PREFIX)) {
    throw new AuthenticationError(
      'API keys can only be used with the Agentrail Customer API.',
    );
  }
}

/** Who made the request, on every log line and report from here on. */
function correlate(
  request: FastifyRequest,
  context: IdentityContext | OrganizationAccessContext,
): void {
  const correlation = correlationOf(request);
  correlation.userId = context.userId;
  if ('orgId' in context) correlation.orgId = context.orgId;
}

const registerAuthentication: FastifyPluginCallback<
  AuthenticationPluginOptions
> = (
  app,
  {
    verifier,
    agentCredentialValidator,
    agentCredentialSecurityFacts,
    accessContext,
    connectedAppTokens,
    apiKeys,
    reportFailure,
  },
  done,
) => {
  app.decorateRequest('principal', null);
  app.decorateRequest('apiKeyContext', null);
  app.decorateRequest('identityContext', null);
  app.decorateRequest('organizationContext', null);
  app.decorateRequest('organizationAdminContext', null);

  // A token the provider signed that the claim rules refuse means its tokens
  // changed or a setting is wrong, and every caller of that kind is refused,
  // so it is logged where deployed environments see it. Every other refusal
  // (no token, expired, a bad signature) stays at the error handler's debug.
  const verify = async (
    request: FastifyRequest,
    credential: string,
    presentation?: TokenPresentation,
  ): Promise<AuthenticatedPrincipal> => {
    try {
      return await verifier.verifyAccessToken(credential, presentation);
    } catch (error) {
      if (error instanceof TokenClaimsRefusedError) {
        request.log.warn({ err: error }, 'signed access token refused');
      }
      throw error;
    }
  };

  // A connected app's token is issued for the MCP server alone,
  // so no route this plugin guards accepts one.
  const authenticate = async (
    request: FastifyRequest,
  ): Promise<AuthenticatedPrincipal> => {
    const credential = extractBearerToken(request.raw.rawHeaders);
    const humanOnly = request.routeOptions.config.humanSessionRequired === true;
    if (humanOnly && credential.startsWith(API_KEY_SECRET_PREFIX))
      throw humanSessionRefused();
    if (humanOnly && connectedAppTokens && !credential.includes('.')) {
      // Agentrail's connected-app tokens are opaque. Verify an opaque token
      // using its own issuer before returning the human-session refusal.
      await ownConnectedApp(credential);
      throw humanSessionRefused();
    }
    refuseApiKey(credential);
    const principal = await verify(request, credential);
    if (principal.mode === 'connected_app') {
      if (humanOnly) throw humanSessionRefused();
      throw new AuthenticationError(
        'A connected-app token works only with the MCP server. Sign in as a person or an agent to use this.',
      );
    }
    if (
      principal.mode === 'claimed_agent' ||
      principal.mode === 'unclaimed_agent'
    ) {
      if (!agentCredentialValidator) {
        throw new AgentCredentialValidationUnavailableError();
      }
      let validation: Awaited<
        ReturnType<ExternalAuthAgentCredentialValidator['validateCredential']>
      >;
      try {
        validation = await agentCredentialValidator.validateCredential({
          credential,
          registrationId: principal.caller.ref,
        });
      } catch (error) {
        throw new AgentCredentialValidationUnavailableError({ cause: error });
      }
      const expectedRegistrationStatus =
        principal.mode === 'claimed_agent' ? 'verified' : 'unverified';
      if (validation.registrationStatus === 'revoked') {
        if (!agentCredentialSecurityFacts) {
          throw new AgentCredentialValidationUnavailableError();
        }
        await agentCredentialSecurityFacts.recordRevocation({
          registrationId: principal.caller.ref,
          tokenId: principal.tokenId,
        });
      }
      if (
        validation.registrationId !== principal.caller.ref ||
        validation.credentialStatus !== 'valid' ||
        validation.registrationStatus !== expectedRegistrationStatus ||
        (principal.externalAuthOrgId !== undefined &&
          validation.externalAuthOrgId !== principal.externalAuthOrgId)
      ) {
        throw new AuthenticationError(
          'This agent credential is no longer valid. Sign the agent in again.',
        );
      }
    }
    request.principal = principal;
    return principal;
  };
  const resolveIdentity = async (request: FastifyRequest) => {
    const principal = await authenticate(request);
    request.identityContext = await accessContext.requireIdentity(
      app.db,
      principal,
    );
    correlate(request, request.identityContext);
  };
  const resolveOrganization = async (request: FastifyRequest) => {
    const principal = await authenticate(request);
    request.organizationContext = await accessContext.requireOrganization(
      app.db,
      principal,
    );
    request.identityContext = request.organizationContext;
    correlate(request, request.organizationContext);
  };
  const requireAuthToken: preHandlerAsyncHookHandler = async (request) =>
    authenticate(request);
  const requireActiveIdentity: preHandlerAsyncHookHandler = async (request) =>
    resolveIdentity(request);
  const requireHumanSession: preHandlerAsyncHookHandler = (request) => {
    const principal = principalOf(request);
    if (
      principal.mode !== 'direct_user' &&
      principal.mode !== 'impersonated_user'
    ) {
      throw humanSessionRefused();
    }
    return Promise.resolve();
  };
  const requireOrganizationMember: preHandlerAsyncHookHandler = async (
    request,
  ) => resolveOrganization(request);
  // The MCP server's only way in: a connected app acting for a member of the
  // organization its authorization is bound to.
  // Agentrail's own token: found by its hash, for one MCP server, and the
  // same principal a WorkOS Connect token made.
  const ownConnectedApp = async (
    credential: string,
  ): Promise<ConnectedAppPrincipal> => {
    if (!connectedAppTokens) {
      throw new AuthenticationError(CONNECTED_APP_TOKEN_REFUSED);
    }
    const token = await connectedAppTokens.server.accessToken(credential);
    if (
      token === undefined ||
      (token.audience !== connectedAppTokens.resource &&
        token.audience !== connectedAppTokens.readOnlyResource)
    ) {
      throw new AuthenticationError(CONNECTED_APP_TOKEN_REFUSED);
    }
    return {
      mode: 'connected_app',
      readOnly: token.audience === connectedAppTokens.readOnlyResource,
      // The CLI is the client the server declares for it, not what the user
      // agent says.
      caller: {
        type: 'app',
        ref: token.clientId,
        interface:
          token.clientId === connectedAppTokens.server.cliClientId
            ? 'cli'
            : 'mcp',
      },
      authority: { externalAuthUserId: token.account.externalAuthUserId },
      externalAuthOrgId: token.account.externalAuthOrgId,
      externalAuthSessionId: token.grantId,
      tokenId: createHash('sha256').update(credential).digest('hex'),
      issuedAt: token.issuedAt,
      expiresAt: token.expiresAt,
    };
  };
  const requireConnectedApp: preHandlerAsyncHookHandler = async (request) => {
    const credential = extractBearerToken(request.raw.rawHeaders);
    refuseApiKey(credential);
    const principal = connectedAppTokens
      ? await ownConnectedApp(credential)
      : await verify(request, credential, {
          userAgent: request.headers['user-agent'],
        });
    if (principal.mode !== 'connected_app') {
      throw new AuthenticationError(
        'The MCP server accepts only a connected-app token. Connect the app and use its token.',
      );
    }
    request.principal = principal;
    request.organizationContext = await accessContext.requireOrganization(
      app.db,
      principal,
    );
    request.identityContext = request.organizationContext;
    correlate(request, request.organizationContext);
  };
  const requireOrganizationAdmin: preHandlerAsyncHookHandler = async (
    request,
  ) => {
    await resolveOrganization(request);
    const adminContext = accessContext.requireAdmin(
      organizationContextOf(request),
    );
    request.organizationContext = adminContext;
    request.organizationAdminContext = adminContext;
  };

  // Only a key's own secret is accepted: a WorkOS session, an agent's token
  // or a connected app's never reaches a verifier here.
  const requireApiKey =
    (permission?: ApiKeyPermission): preHandlerAsyncHookHandler =>
    async (request, reply) => {
      let credential: string;
      try {
        credential = extractBearerToken(request.raw.rawHeaders);
      } catch (error: unknown) {
        if (!(error instanceof AuthenticationError)) throw error;
        throw new AuthenticationError(API_KEY_REQUIRED, { cause: error });
      }
      if (!credential.startsWith(API_KEY_SECRET_PREFIX)) {
        throw new AuthenticationError(API_KEY_REQUIRED);
      }
      const principal = await apiKeys?.authenticate(credential);
      if (principal === undefined) {
        throw new AuthenticationError(API_KEY_REFUSED);
      }
      if (
        permission !== undefined &&
        !principal.permissions.includes(permission)
      ) {
        throw new InsufficientApiKeyScopeError(permission);
      }
      request.apiKeyContext = apiKeyAccessContext(principal);
      // After the response: a busy key writes at most once a minute, and a
      // failed write is reported without changing what the client got.
      reply.raw.once('finish', () => {
        apiKeys?.touchLastUsed(principal).catch((error: unknown) => {
          if (!(error instanceof Error)) throw error;
          request.log.error({ err: error }, 'API key last-used write failed');
          reportFailure?.(error);
        });
      });
      const correlation = correlationOf(request);
      correlation.orgId = principal.orgId;
      correlation.workspaceId = principal.workspaceId;
    };
  app.decorate('requireAuthToken', requireAuthToken);
  app.decorate('requireActiveIdentity', requireActiveIdentity);
  app.decorate('requireHumanSession', requireHumanSession);
  app.decorate('requireOrganizationMember', requireOrganizationMember);
  app.decorate('requireOrganizationAdmin', requireOrganizationAdmin);
  app.decorate('requireConnectedApp', requireConnectedApp);
  app.decorate('requireApiKey', requireApiKey);
  done();
};

export const authenticationPlugin = fastifyPlugin(registerAuthentication, {
  name: 'authentication',
  dependencies: ['database'],
});
