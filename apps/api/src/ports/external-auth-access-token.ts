import type {
  ApiKeyPermission,
  ConnectedAppInterface,
} from '@agentrail/contracts';

interface PrincipalBase {
  tokenId: string;
  externalAuthOrgId?: string;
  issuedAt: Date;
  expiresAt: Date;
}

export interface DirectUserPrincipal extends PrincipalBase {
  mode: 'direct_user';
  caller: { type: 'user'; externalAuthUserId: string };
  authority: { externalAuthUserId: string };
  externalAuthSessionId: string;
}

export interface ImpersonatedUserPrincipal extends PrincipalBase {
  mode: 'impersonated_user';
  caller: { type: 'support'; ref: string };
  authority: { externalAuthUserId: string };
  externalAuthSessionId: string;
}

export interface ClaimedAgentPrincipal extends PrincipalBase {
  mode: 'claimed_agent';
  caller: { type: 'agent'; ref: string };
  authority: { externalAuthUserId: string };
  externalAuthOrgId: string;
  scopes: readonly string[];
}

/**
 * An MCP host or the Agentrail CLI acting for a user through an OAuth
 * authorization: the app is the caller, the user is the authority, bound to
 * the one organization chosen at consent. Accepted only by the MCP server.
 */
export interface ConnectedAppPrincipal extends PrincipalBase {
  mode: 'connected_app';
  /**
   * The app, by its OAuth client ID, and how it reaches Agentrail: `cli` for
   * the Agentrail CLI, `mcp` for any other MCP host. Audit facts record both.
   */
  caller: { type: 'app'; ref: string; interface: ConnectedAppInterface };
  authority: { externalAuthUserId: string };
  externalAuthOrgId: string;
  /** The authorization (WorkOS consent) this token belongs to. */
  externalAuthSessionId: string;
  /** Issued for the read-only MCP server, and accepted there alone. */
  readOnly: boolean;
}

export interface UnclaimedAgentPrincipal extends PrincipalBase {
  mode: 'unclaimed_agent';
  caller: { type: 'agent'; ref: string };
  authority: null;
  scopes: readonly string[];
}

/**
 * A workspace API key, found by the hash of its secret. It is deliberately not an
 * `AuthenticatedPrincipal`: it names no person, organization claim or
 * session, so no preHandler but `requireApiKey` can hold one, and the
 * access-context service never resolves it from a WorkOS claim.
 */
export interface ApiKeyPrincipal {
  readonly mode: 'api_key';
  /** The key, by its `api_keys.id`. */
  readonly caller: { readonly type: 'api_key'; readonly ref: string };
  readonly orgId: string;
  readonly workspaceId: string;
  readonly permissions: readonly ApiKeyPermission[];
}

/** How a token arrived, for what the token itself cannot say. */
export interface TokenPresentation {
  readonly userAgent?: string | undefined;
}

/**
 * The CLI names itself in its user agent; every other connected app is an MCP
 * host. Any app can send that user agent, so this is a label for people and
 * never a check: the token's client ID is the app's identity.
 */
export function connectedAppInterfaceOf(
  userAgent: string | undefined,
): ConnectedAppInterface {
  return userAgent?.startsWith('agentrail-cli/') === true ? 'cli' : 'mcp';
}

export type AuthenticatedPrincipal =
  | DirectUserPrincipal
  | ImpersonatedUserPrincipal
  | ClaimedAgentPrincipal
  | ConnectedAppPrincipal
  | UnclaimedAgentPrincipal;

export type AuthorizedPrincipal = Exclude<
  AuthenticatedPrincipal,
  UnclaimedAgentPrincipal
>;

export interface ExternalAuthAccessTokenVerifier {
  verifyAccessToken(
    token: string,
    presentation?: TokenPresentation,
  ): Promise<AuthenticatedPrincipal>;
}

export interface ExternalAuthAgentCredentialValidator {
  validateCredential(input: {
    credential: string;
    registrationId: string;
  }): Promise<{
    credentialStatus: 'valid' | 'invalid';
    registrationId: string;
    externalAuthOrgId?: string;
    registrationStatus:
      'unverified' | 'verified' | 'expired' | 'revoked' | 'unknown';
  }>;
}
