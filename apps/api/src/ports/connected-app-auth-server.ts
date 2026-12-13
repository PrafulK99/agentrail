import type { IncomingMessage, ServerResponse } from 'node:http';

import type { ConnectedAppAuthRecordKind } from '@agentrail/db';

/**
 * Agentrail's own OAuth authorization server for MCP hosts and the CLI. The library behind it stays
 * in `src/adapters/oauth-server/`; the module, services and auth plugin reach
 * it only through this port.
 */

/** The one scope both MCP servers take; the token check never reads it. */
export const MCP_SCOPE = 'mcp';
export const DEVICE_CODE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';

/** Where the sign-in server answers on the MCP host. */
export const SIGN_IN_ROUTES = {
  authorization: '/oauth/authorize',
  token: '/oauth/token',
  registration: '/oauth/register',
  device_authorization: '/oauth/device_authorization',
  code_verification: '/device',
  revocation: '/oauth/revoke',
  jwks: '/oauth/jwks',
} as const;

/**
 * Every path the library answers, each mounted as a Fastify route of its own:
 * its routes above, their resume paths, its sign-out step, and its metadata.
 * Not a registration's management path: no client manages its registration,
 * so that path could only fail.
 */
export const SIGN_IN_PATHS: readonly string[] = [
  ...Object.values(SIGN_IN_ROUTES),
  `${SIGN_IN_ROUTES.authorization}/:uid`,
  `${SIGN_IN_ROUTES.code_verification}/:uid`,
  '/session/end',
  '/session/end/confirm',
  '/session/end/success',
  '/.well-known/oauth-authorization-server',
  '/.well-known/openid-configuration',
];

/** One person in one organization: what the library calls an account. */
export interface ConnectedAppAccount {
  readonly externalAuthUserId: string;
  readonly externalAuthOrgId: string;
}

/** A pending sign-in behind the approval page. */
export interface PendingSignIn {
  readonly uid: string;
  readonly clientId: string;
  /** The name the app gave itself; undefined when it gave none. */
  readonly clientName: string | undefined;
  /** The host the browser goes back to; null for a device sign-in. */
  readonly returnHost: string | null;
  readonly resource: 'full' | 'read_only';
  /** The code the person confirmed, shown on the approval page. */
  readonly device: { readonly userCode: string } | null;
  readonly expiresAt: Date;
}

/** What an access token the server issued says. */
export interface ConnectedAppAccessToken {
  readonly clientId: string;
  readonly grantId: string;
  readonly account: ConnectedAppAccount;
  readonly audience: string;
  readonly issuedAt: Date;
  readonly expiresAt: Date;
}

export type FinishResult =
  | {
      readonly kind: 'approved';
      readonly account: ConnectedAppAccount;
      readonly grantId: string;
    }
  | { readonly kind: 'denied' };

export type GrantRevokedReason =
  'refresh_token_reused' | 'authorization_code_reused' | 'revoked_by_app';

export interface GrantRevoked {
  readonly grantId: string;
  readonly account: ConnectedAppAccount;
  readonly reason: GrantRevokedReason;
}

export interface ConnectedAppAuthServer {
  /** The issuer: the MCP server's origin. */
  readonly issuer: string;
  /** The CLI's client ID in this environment. */
  readonly cliClientId: string;
  /** The library's request handler, for the routes that mount it. */
  handle(request: IncomingMessage, response: ServerResponse): Promise<void>;
  /** The pending sign-in this browser's cookie names, or undefined. */
  interactionOf(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<{ readonly uid: string } | undefined>;
  /**
   * Records the approval's answer on the pending sign-in this browser's
   * cookie names, and the address the browser goes on to. Writes no response.
   */
  finish(
    request: IncomingMessage,
    response: ServerResponse,
    result: FinishResult,
  ): Promise<string>;
  pendingSignIn(uid: string): Promise<PendingSignIn | undefined>;
  /** Records the grant an approval gives; its id. */
  grant(input: {
    readonly uid: string;
    readonly account: ConnectedAppAccount;
  }): Promise<string>;
  accessToken(token: string): Promise<ConnectedAppAccessToken | undefined>;
  /** The name a client gave itself; undefined when it gave none or cannot be read. */
  clientName(clientId: string): Promise<string | undefined>;
  /** Ends everything issued under a grant. */
  revokeGrant(grantId: string): Promise<void>;
  /**
   * Records a device sign-in's poll of the token endpoint: `too_soon` is told
   * to slow down (RFC 8628 §3.5), which the library never does itself.
   */
  devicePoll(deviceCode: string): Promise<'on_time' | 'too_soon' | 'unknown'>;
  /** The sign-in error page, for routes outside the library. */
  errorPage(message: string): string;
}

/**
 * What the organization switch asks the rest of the API: that
 * the authorization it switches from is still connected, and that the person
 * may act in the target organization. Each throws a refusal the switch turns
 * into an OAuth error the CLI shows.
 */
export interface OrganizationSwitchPolicy {
  /** Throws `SwitchRefusedError` when the authorization was disconnected. */
  requireConnected(input: {
    readonly account: ConnectedAppAccount;
    readonly grantId: string;
  }): Promise<void>;
  /**
   * The target organization's WorkOS id, for a person who is an active
   * member with agent access on; throws `SwitchRefusedError` otherwise.
   */
  externalAuthOrgIdFor(input: {
    readonly account: ConnectedAppAccount;
    readonly orgId: string;
  }): Promise<string>;
}

/** A switch the person may not make, with what to tell them. */
export class SwitchRefusedError extends Error {
  override readonly name = 'SwitchRefusedError';
}

/** The storage the library's records go through (record-repository.ts). */
export interface ConnectedAppAuthRecordStore {
  upsert(record: {
    readonly kind: ConnectedAppAuthRecordKind;
    readonly idHash: Buffer;
    readonly payload: Record<string, unknown>;
    readonly grantId: string | null;
    readonly sessionUid: string | null;
    readonly userCode: string | null;
    readonly expiresAt: Date;
  }): Promise<void>;
  find(
    kind: ConnectedAppAuthRecordKind,
    idHash: Buffer,
  ): Promise<StoredAuthRecord | undefined>;
  findSessionByUid(uid: string): Promise<StoredAuthRecord | undefined>;
  findDeviceByUserCode(userCode: string): Promise<StoredAuthRecord | undefined>;
  /** False when it was already consumed or is gone. */
  consume(kind: ConnectedAppAuthRecordKind, idHash: Buffer): Promise<boolean>;
  destroy(kind: ConnectedAppAuthRecordKind, idHash: Buffer): Promise<void>;
  destroyGrant(grantId: string): Promise<void>;
  renewClient(idHash: Buffer): Promise<void>;
  recordDevicePoll(idHash: Buffer): Promise<'on_time' | 'too_soon' | 'unknown'>;
}

export interface StoredAuthRecord {
  readonly payload: Record<string, unknown>;
  readonly consumedAt: Date | null;
}
