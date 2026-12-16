import type { DatabaseRuntime, SessionCookiePolicy } from '@agentrail/db';

import { auditWriter, type AuditWriter } from '../../audit/audit-writer.js';
import { normalizeEmail } from '../../domain/normalize-email.js';
import {
  ApplicationError,
  AuthenticationError,
  AuthorizationError,
} from '../../errors/index.js';
import {
  LocalAuthMailUnavailableError,
  type LocalAuthMailer,
} from '../../ports/local-auth-mailer.js';
import { countPendingInvitations } from '../identity/repository.js';
import { newLocalUserId } from './ids.js';
import { hashSecret, randomSecret } from './keys.js';
import { decoyPasswordHash, hashPassword, verifyPassword } from './password.js';
import {
  consumePasswordResetToken,
  consumeVerificationToken,
  findActiveMembershipByOrganizationExternalId,
  findActiveMembershipForSession,
  findRetiredRefreshToken,
  findUserWithCredentialsByEmail,
  insertCredentials,
  insertLocalUser,
  insertSession,
  lockCredentialsForSignIn,
  lockLiveSessionByRefreshHash,
  revokeSession,
  revokeUserSessions,
  rotateSession,
  setPasswordResetToken,
  setVerificationToken,
} from './repository.js';
import { mintSessionAccessToken } from './session-tokens.js';

export const SESSION_LIFETIME_SECONDS = 14 * 24 * 60 * 60;
const VERIFICATION_TOKEN_SECONDS = 24 * 60 * 60;
const RESET_TOKEN_SECONDS = 60 * 60;

const IDENTITY_BOOTSTRAP_CREATED = 'identity.bootstrap_created';
const USER_RESOURCE = 'user';

/** A person's email could not be sent; nothing they asked for is lost. */
export class SignInEmailUnavailableError extends ApplicationError {
  readonly code = 'EMAIL_UNAVAILABLE';
  readonly statusCode = 503;
  constructor(options?: ErrorOptions) {
    super(
      'We could not send the email right now. Try again in a moment.',
      options,
    );
  }
}

/** A verification or reset link that is unknown, used or expired. */
export class SignInLinkInvalidError extends ApplicationError {
  readonly code = 'LINK_INVALID';
  readonly statusCode = 400;
  constructor() {
    super('This link is not valid or has expired. Ask for a new one.');
  }
}

const CREDENTIALS_REFUSED = 'That email and password do not match.';
const SESSION_REFUSED = 'Your session has ended. Sign in again.';

/** What a new or refreshed session hands the client. */
export interface IssuedSession {
  readonly accessToken: string;
  readonly accessTokenExpiresAt: Date;
  /** Set as an HttpOnly cookie by the route; never in a response body. */
  readonly refreshToken: string;
  /** Sent back in `X-CSRF-Token` with each refresh and sign-out. */
  readonly csrfToken: string;
  readonly sessionExpiresAt: Date;
  readonly cookiePolicy: SessionCookiePolicy;
  /** The organization's directory ID the session acts in, if any. */
  readonly organizationId: string | null;
}

export interface LocalAuthService {
  /** Where the refresh cookie may travel: plain-HTTP loopback, or HTTPS. */
  readonly cookiePolicy: SessionCookiePolicy;
  signUp(input: { email: string; password: string }): Promise<{
    kind: 'verification_sent' | 'invitation_required';
  }>;
  logIn(input: {
    email: string;
    password: string;
    organizationId?: string;
    userAgent: string | null;
  }): Promise<IssuedSession>;
  refresh(input: {
    refreshToken: string;
    csrfToken: string;
    organizationId?: string;
  }): Promise<IssuedSession>;
  logOut(input: { refreshToken: string; csrfToken: string }): Promise<void>;
  resendVerification(input: { email: string }): Promise<void>;
  verifyEmail(input: { token: string }): Promise<void>;
  requestPasswordReset(input: { email: string }): Promise<void>;
  confirmPasswordReset(input: {
    token: string;
    password: string;
  }): Promise<void>;
}

export interface LocalAuthServiceDependencies {
  readonly allowSignups?: boolean;
  readonly database: DatabaseRuntime['db'];
  readonly mailer: LocalAuthMailer;
  /** Signs session access tokens (the `session` key). */
  readonly sessionKey: Buffer;
  /** The web app's origin: where verification and reset links open. */
  readonly webAppUrl: string;
  readonly cookiePolicy: SessionCookiePolicy;
  /** Reports a failure that must not change the answer, such as a reset email. */
  readonly reportFailure: (error: Error) => void;
  readonly audits?: AuditWriter;
  readonly now?: () => Date;
}

const plus = (date: Date, seconds: number) =>
  new Date(date.getTime() + seconds * 1000);

export function createLocalAuthService({
  allowSignups = true,
  database,
  mailer,
  sessionKey,
  webAppUrl,
  cookiePolicy,
  reportFailure,
  audits = auditWriter,
  now = () => new Date(),
}: LocalAuthServiceDependencies): LocalAuthService {
  const linkTo = (path: string, token: string) => {
    const url = new URL(path, webAppUrl);
    url.searchParams.set('token', token);
    return url.href;
  };

  const sendVerification = async (email: string, token: string) => {
    try {
      await mailer.sendEmailVerification({
        to: email,
        verifyUrl: linkTo('/verify-email', token),
      });
    } catch (error) {
      if (error instanceof LocalAuthMailUnavailableError) {
        throw new SignInEmailUnavailableError({ cause: error });
      }
      throw error;
    }
  };

  const issue = async (input: {
    sessionId: string;
    externalUserId: string;
    organizationId: string | null;
    refreshToken: string;
    csrfToken: string;
    sessionExpiresAt: Date;
    issuedAt: Date;
  }): Promise<IssuedSession> => {
    const access = await mintSessionAccessToken(
      {
        externalUserId: input.externalUserId,
        sessionId: input.sessionId,
        externalOrgId: input.organizationId,
      },
      sessionKey,
      input.issuedAt,
    );
    return {
      accessToken: access.token,
      accessTokenExpiresAt: access.expiresAt,
      refreshToken: input.refreshToken,
      csrfToken: input.csrfToken,
      sessionExpiresAt: input.sessionExpiresAt,
      cookiePolicy,
      organizationId: input.organizationId,
    };
  };

  return {
    cookiePolicy,

    async signUp({ email: rawEmail, password }) {
      const email = normalizeEmail(rawEmail);
      if (
        !allowSignups &&
        (await countPendingInvitations(database, { email, now: now() })) === 0
      )
        return { kind: 'invitation_required' };
      const passwordHash = await hashPassword(password);
      const verificationToken = randomSecret();
      const at = now();
      const created = await database
        .transaction()
        .execute(async (transaction) => {
          const user = await insertLocalUser(transaction, {
            externalAuthId: newLocalUserId(),
            email,
          });
          // Taken: answered as a new sign-up, so the form says nothing of
          // who has an account. The owner can reset their password.
          if (!user) return false;
          await insertCredentials(transaction, {
            userId: user.id,
            passwordHash,
            verificationTokenHash: hashSecret(verificationToken),
            verificationExpiresAt: plus(at, VERIFICATION_TOKEN_SECONDS),
            now: at,
          });
          await audits.append(transaction, {
            orgId: null,
            attribution: {
              caller: { type: 'external_auth', ref: user.external_auth_id },
              authorityUserId: null,
              authenticationMode: 'external_auth',
            },
            action: IDENTITY_BOOTSTRAP_CREATED,
            resourceType: USER_RESOURCE,
            resourceId: user.id,
            metadata: {},
            correlationId: null,
          });
          return true;
        });
      if (created) await sendVerification(email, verificationToken);
      return { kind: 'verification_sent' };
    },

    async logIn({ email: rawEmail, password, organizationId, userAgent }) {
      const email = normalizeEmail(rawEmail);
      const user = await findUserWithCredentialsByEmail(database, email);
      const stored = user?.password_hash ?? (await decoyPasswordHash());
      const matches = await verifyPassword(password, stored);
      if (!user?.password_hash || !matches) {
        throw new AuthenticationError(CREDENTIALS_REFUSED);
      }
      if (user.status !== 'active') {
        throw new AuthorizationError(
          'Your account is disabled. Contact support for help.',
        );
      }
      const verifiedHash = user.password_hash;
      const verifiedChangedAt = user.password_changed_at?.getTime();
      const at = now();
      const refreshToken = randomSecret();
      const csrfToken = randomSecret();
      // Argon2id ran above, outside any transaction. The session is written
      // only while the password it verified is locked and still the same,
      // so a reset that lands in between refuses this sign-in instead of
      // leaving it a session the reset never ended.
      const { session, externalOrgId } = await database
        .transaction()
        .execute(async (transaction) => {
          const current = await lockCredentialsForSignIn(transaction, user.id);
          if (
            !current ||
            current.password_hash !== verifiedHash ||
            current.password_changed_at.getTime() !== verifiedChangedAt ||
            current.status !== 'active'
          ) {
            throw new AuthenticationError(CREDENTIALS_REFUSED);
          }
          let orgId: string | null = null;
          let orgRef: string | null = null;
          if (organizationId !== undefined) {
            const membership =
              await findActiveMembershipByOrganizationExternalId(transaction, {
                externalOrgId: organizationId,
                userId: user.id,
              });
            if (!membership) {
              throw new AuthorizationError(
                'You are not an active member of that organization.',
              );
            }
            orgId = membership.org_id;
            orgRef = membership.org_external_auth_id;
          }
          const inserted = await insertSession(transaction, {
            userId: user.id,
            orgId,
            refreshTokenHash: hashSecret(refreshToken),
            csrfTokenHash: hashSecret(csrfToken),
            cookiePolicy,
            userAgent,
            expiresAt: plus(at, SESSION_LIFETIME_SECONDS),
            now: at,
          });
          return { session: inserted, externalOrgId: orgRef };
        });
      return issue({
        sessionId: session.id,
        externalUserId: user.external_auth_id,
        organizationId: externalOrgId,
        refreshToken,
        csrfToken,
        sessionExpiresAt: session.expires_at,
        issuedAt: at,
      });
    },

    async refresh({ refreshToken, csrfToken, organizationId }) {
      const at = now();
      const nextRefresh = randomSecret();
      const nextCsrf = randomSecret();
      const presentedHash = hashSecret(refreshToken);
      const outcome = await database
        .transaction()
        .execute(async (transaction) => {
          const session = await lockLiveSessionByRefreshHash(transaction, {
            refreshTokenHash: presentedHash,
            now: at,
          });
          if (!session) {
            // A refresh token a rotation already replaced was copied: whoever
            // holds it, and whoever holds its successor, are both cut off.
            // The revocation commits with this transaction, before the
            // refusal is thrown outside it.
            const retired = await findRetiredRefreshToken(
              transaction,
              presentedHash,
            );
            if (retired) {
              await revokeSession(transaction, {
                sessionId: retired.session_id,
                now: at,
              });
            }
            return { kind: 'refused' as const };
          }
          if (
            session.csrf_token_hash !== hashSecret(csrfToken) ||
            session.user_status !== 'active'
          ) {
            return { kind: 'refused' as const };
          }
          // The organization is rechecked each time: a membership that
          // ended, or an organization disabled, no longer travels in the
          // session's tokens.
          let orgId: string | null = null;
          let externalOrgId: string | null = null;
          if (organizationId !== undefined) {
            const membership =
              await findActiveMembershipByOrganizationExternalId(transaction, {
                externalOrgId: organizationId,
                userId: session.user_id,
              });
            if (!membership) {
              throw new AuthorizationError(
                'You are not an active member of that organization.',
              );
            }
            orgId = membership.org_id;
            externalOrgId = membership.org_external_auth_id;
          } else if (session.org_id !== null) {
            const membership = await findActiveMembershipForSession(
              transaction,
              { orgId: session.org_id, userId: session.user_id },
            );
            if (membership) {
              orgId = membership.org_id;
              externalOrgId = membership.org_external_auth_id;
            }
          }
          await rotateSession(transaction, {
            sessionId: session.id,
            retiredRefreshTokenHash: presentedHash,
            refreshTokenHash: hashSecret(nextRefresh),
            csrfTokenHash: hashSecret(nextCsrf),
            orgId,
            now: at,
          });
          return {
            kind: 'rotated' as const,
            sessionId: session.id,
            externalUserId: session.external_auth_id,
            externalOrgId,
            sessionExpiresAt: session.expires_at,
          };
        });
      if (outcome.kind === 'refused') {
        throw new AuthenticationError(SESSION_REFUSED);
      }
      const rotated = outcome;
      return issue({
        sessionId: rotated.sessionId,
        externalUserId: rotated.externalUserId,
        organizationId: rotated.externalOrgId,
        refreshToken: nextRefresh,
        csrfToken: nextCsrf,
        sessionExpiresAt: rotated.sessionExpiresAt,
        issuedAt: at,
      });
    },

    async logOut({ refreshToken, csrfToken }) {
      const at = now();
      await database.transaction().execute(async (transaction) => {
        const session = await lockLiveSessionByRefreshHash(transaction, {
          refreshTokenHash: hashSecret(refreshToken),
          now: at,
        });
        if (!session || session.csrf_token_hash !== hashSecret(csrfToken)) {
          throw new AuthenticationError(SESSION_REFUSED);
        }
        await revokeSession(transaction, { sessionId: session.id, now: at });
      });
    },

    async resendVerification({ email: rawEmail }) {
      const email = normalizeEmail(rawEmail);
      const user = await findUserWithCredentialsByEmail(database, email);
      if (!user?.password_hash || user.email_verified_at !== null) return;
      const token = randomSecret();
      const at = now();
      const updated = await setVerificationToken(database, {
        userId: user.id,
        tokenHash: hashSecret(token),
        expiresAt: plus(at, VERIFICATION_TOKEN_SECONDS),
        now: at,
      });
      if (updated.numUpdatedRows === 0n) return;
      await sendVerification(email, token);
    },

    async verifyEmail({ token }) {
      const verified = await consumeVerificationToken(database, {
        tokenHash: hashSecret(token),
        now: now(),
      });
      if (!verified) throw new SignInLinkInvalidError();
    },

    async requestPasswordReset({ email: rawEmail }) {
      const email = normalizeEmail(rawEmail);
      const user = await findUserWithCredentialsByEmail(database, email);
      // Answered the same whether or not the address has an account.
      if (!user?.password_hash || user.status !== 'active') return;
      const token = randomSecret();
      const at = now();
      await setPasswordResetToken(database, {
        userId: user.id,
        tokenHash: hashSecret(token),
        expiresAt: plus(at, RESET_TOKEN_SECONDS),
        now: at,
      });
      try {
        await mailer.sendPasswordReset({
          to: email,
          resetUrl: linkTo('/reset-password', token),
        });
      } catch (error) {
        if (!(error instanceof LocalAuthMailUnavailableError)) throw error;
        // Reported, never answered: a failure only for real accounts would
        // tell the form who has one.
        reportFailure(error);
      }
    },

    async confirmPasswordReset({ token, password }) {
      const passwordHash = await hashPassword(password);
      const at = now();
      await database.transaction().execute(async (transaction) => {
        const reset = await consumePasswordResetToken(transaction, {
          tokenHash: hashSecret(token),
          passwordHash,
          now: at,
        });
        if (!reset) throw new SignInLinkInvalidError();
        await revokeUserSessions(transaction, {
          userId: reset.user_id,
          now: at,
        });
      });
    },
  };
}
