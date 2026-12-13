import type { IdentityBootstrapResponse } from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import {
  accessContextService,
  EmailNotVerifiedError,
  type AccessContextService,
} from '../../access/access-context-service.js';
import {
  auditWriter,
  type AuditAttribution,
  type AuditWriter,
} from '../../audit/audit-writer.js';
import { buildStatusChange } from '../../domain/lifecycle-fields.js';
import { normalizeEmail } from '../../domain/normalize-email.js';
import {
  ApplicationError,
  AuthenticationError,
  AuthorizationError,
  RetryableThirdPartyError,
  TerminalThirdPartyError,
} from '../../errors/index.js';
import type { AuthenticatedPrincipal } from '../../ports/external-auth-access-token.js';
import type { IdentityDirectory } from '../../ports/external-auth.js';
import { ExternalAuthAdapterError } from '../../ports/external-auth-error.js';
import { hasSignupAdmission } from '../organizations/signup-admission.js';
import {
  countOtherActiveAdmins,
  countPendingInvitations,
  findUserByEmail,
  findUserByExternalAuthId,
  hasOrganizationCreationReservation,
  insertUser,
  listActiveAdminOrganizationsForUser,
  updateOrganizationStatus,
  updateUserStatus,
} from './repository.js';
import { signupCreatedEvent, type SignupPublisher } from './signup-events.js';

const IDENTITY_BOOTSTRAP_CREATED = 'identity.bootstrap_created';
const IDENTITY_EMAIL_CHANGED = 'identity.email_changed';
const ORGANIZATION_FINAL_ADMIN_RESTRICTED =
  'organization.final_admin_identity_restricted';
const USER_RESOURCE = 'user';
const ORGANIZATION_RESOURCE = 'organization';

class IdentityReconciliationRequiredError extends ApplicationError {
  readonly code = 'IDENTITY_RECONCILIATION_REQUIRED';
  readonly statusCode = 409;
  constructor() {
    super(
      'Your account needs a check by our support team before you can continue. Contact support.',
    );
  }
}

/** A new account whose announcement Inngest did not accept: nobody is told of it. */
export class SignupNotAnnouncedError extends Error {
  override readonly name = 'SignupNotAnnouncedError';
}

/** Told of what a bootstrap did, after it committed. */
export interface BootstrapObserver {
  /**
   * The bootstrap made this account; a later sign-in into it does not.
   * Called inside the sign-up, after its commit: it must not throw.
   */
  onCreated(account: { readonly userId: string; readonly email: string }): void;
}

export interface IdentityService {
  bootstrap(
    principal: AuthenticatedPrincipal,
    observer?: BootstrapObserver,
  ): Promise<IdentityBootstrapResponse>;
}

interface IdentityServiceDependencies {
  database: DatabaseRuntime['db'];
  externalAuth: Pick<IdentityDirectory, 'getUser'>;
  /** Whether creating an organization asks for an invite code. */
  inviteCodeRequired: boolean;
  accessContext?: AccessContextService;
  audits?: AuditWriter;
  now?: () => Date;
  /**
   * Present where new sign-ups are posted to Slack
   * (`SIGNUP_SLACK_WEBHOOK_URL`): each account the bootstrap creates is
   * published once, after its transaction commits.
   */
  signups?: {
    readonly publisher: SignupPublisher;
    readonly reportFailure: (error: Error) => void;
  };
}

/**
 * The identity provider's error, answered as what it means for the caller: a
 * user the provider no longer has must sign in again, a refusal of our own
 * request or an answer we cannot read is the provider rejecting us, and
 * anything else is the provider being unavailable for now.
 */
function translateUserLookupFailure(error: unknown): never {
  if (!(error instanceof ExternalAuthAdapterError)) throw error;
  if (error.kind === 'not_found') {
    throw new AuthenticationError(
      'Your session is no longer valid. Sign in again.',
      { cause: error },
    );
  }
  if (
    error.kind === 'authentication_or_configuration' ||
    error.kind === 'contract_mismatch' ||
    error.kind === 'invalid_request' ||
    error.kind === 'conflict_or_invalid_state'
  ) {
    throw new TerminalThirdPartyError(
      'Sign-in is not available right now. Contact support if this keeps happening.',
      { cause: error },
    );
  }
  throw new RetryableThirdPartyError(
    'Sign-in is not available right now. Try again in a moment.',
    { cause: error },
  );
}

/**
 * Who a bootstrap's facts name. A person's own sign-in is recorded as their
 * WorkOS account, as it always was. A support session is recorded like every
 * other change it makes: the staff member as caller, the person it signed in
 * as as authority.
 */
function bootstrapAttribution(
  principal: Extract<
    AuthenticatedPrincipal,
    { mode: 'direct_user' | 'impersonated_user' }
  >,
  userId: string,
): AuditAttribution {
  if (principal.mode === 'impersonated_user') {
    return {
      caller: principal.caller,
      authorityUserId: userId,
      authenticationMode: 'impersonated_user',
    };
  }
  return {
    caller: {
      type: 'external_auth',
      ref: principal.authority.externalAuthUserId,
    },
    authorityUserId: null,
    authenticationMode: 'external_auth',
  };
}

export function createIdentityService({
  database,
  externalAuth,
  inviteCodeRequired,
  accessContext = accessContextService,
  audits = auditWriter,
  now = () => new Date(),
  signups,
}: IdentityServiceDependencies): IdentityService {
  return {
    async bootstrap(principal, observer) {
      if (
        principal.mode !== 'direct_user' &&
        principal.mode !== 'impersonated_user'
      ) {
        throw new AuthorizationError(
          'Only a person signed in to Agentrail can do this, not an agent or a connected app.',
        );
      }
      const externalAuthUserId = principal.authority.externalAuthUserId;
      const attributionFor = (userId: string) =>
        bootstrapAttribution(principal, userId);
      const externalUser = await externalAuth
        .getUser(externalAuthUserId)
        .catch(translateUserLookupFailure);
      if (externalUser.externalAuthId !== externalAuthUserId) {
        throw new IdentityReconciliationRequiredError();
      }
      if (!externalUser.emailVerified) throw new EmailNotVerifiedError();

      const canonicalEmail = normalizeEmail(externalUser.email);
      const changedAt = now();
      const result = await database
        .transaction()
        .execute(async (transaction) => {
          let user = await findUserByExternalAuthId(
            transaction,
            externalAuthUserId,
          );
          let created = false;
          if (!user) {
            const emailOwner = await findUserByEmail(
              transaction,
              canonicalEmail,
            );
            if (emailOwner) throw new IdentityReconciliationRequiredError();
            user = await insertUser(transaction, {
              externalAuthId: externalAuthUserId,
              email: canonicalEmail,
            });
            if (!user) {
              const racedSubject = await findUserByExternalAuthId(
                transaction,
                externalAuthUserId,
              );
              if (!racedSubject || racedSubject.email !== canonicalEmail) {
                throw new IdentityReconciliationRequiredError();
              }
              user = racedSubject;
            } else {
              created = true;
              await audits.append(transaction, {
                orgId: null,
                attribution: attributionFor(user.id),
                action: IDENTITY_BOOTSTRAP_CREATED,
                resourceType: USER_RESOURCE,
                resourceId: user.id,
                metadata: {},
                correlationId: null,
              });
            }
          }

          if (user.status === 'disabled') {
            throw new AuthorizationError(
              'Your account is disabled. Contact support for help.',
            );
          }
          if (user.email !== canonicalEmail) {
            const statusChange = buildStatusChange({
              status: 'disabled' as const,
              changedBy: null,
              now: changedAt,
            });
            await updateUserStatus(transaction, user.id, statusChange);
            await audits.append(transaction, {
              orgId: null,
              attribution: attributionFor(user.id),
              action: IDENTITY_EMAIL_CHANGED,
              resourceType: USER_RESOURCE,
              resourceId: user.id,
              metadata: {},
              correlationId: null,
            });

            const adminOrganizations =
              await listActiveAdminOrganizationsForUser(transaction, user.id);
            for (const organization of adminOrganizations) {
              if (
                (await countOtherActiveAdmins(
                  transaction,
                  organization.orgId,
                  user.id,
                )) === 0
              ) {
                await updateOrganizationStatus(
                  transaction,
                  organization.orgId,
                  statusChange,
                );
                await audits.append(transaction, {
                  orgId: organization.orgId,
                  attribution: attributionFor(user.id),
                  action: ORGANIZATION_FINAL_ADMIN_RESTRICTED,
                  resourceType: ORGANIZATION_RESOURCE,
                  resourceId: organization.orgId,
                  metadata: {},
                  correlationId: null,
                });
              }
            }
            return { reconciliationRequired: true as const, userId: user.id };
          }
          return {
            reconciliationRequired: false as const,
            userId: user.id,
            created,
          };
        });

      if (result.reconciliationRequired) {
        throw new IdentityReconciliationRequiredError();
      }
      // Only the request whose insert made the account announces it: a
      // later sign-in finds the account, and a racing one lost the insert.
      // After the commit, so a bootstrap that rolled back announces nothing.
      if (result.created) {
        observer?.onCreated({ userId: result.userId, email: canonicalEmail });
      }
      if (result.created && signups) {
        await signups.publisher
          .publish(
            signupCreatedEvent({
              userId: result.userId,
              email: canonicalEmail,
            }),
          )
          .catch((error: unknown) => {
            // Reported, and the sign-in goes on: failing it would not bring
            // the announcement back, since the account already exists.
            signups.reportFailure(
              new SignupNotAnnouncedError(
                'Announcing a new sign-up failed: Inngest did not accept the event',
                { cause: error },
              ),
            );
          });
      }
      const identity = await accessContext.requireIdentity(database, principal);
      const [
        pendingInvitationCount,
        hasReservation,
        admitted,
        defaultSwitchCandidate,
      ] = await Promise.all([
        countPendingInvitations(database, {
          email: canonicalEmail,
          now: changedAt,
        }),
        hasOrganizationCreationReservation(database, identity.userId),
        hasSignupAdmission(database, identity.userId),
        accessContext.findDefaultSwitchCandidate(database, identity.userId),
      ]);
      // Someone who already began creating their organization finishes it
      // without a code, however the setting has changed since.
      const needsInviteCode =
        inviteCodeRequired && !hasReservation && !admitted;

      return {
        userId: identity.userId,
        email: canonicalEmail,
        canCreateOrganization: !hasReservation && !needsInviteCode,
        inviteCodeRequired: needsInviteCode,
        inviteCodesEnabled: inviteCodeRequired,
        pendingInvitationCount,
        ...(defaultSwitchCandidate ? { defaultSwitchCandidate } : {}),
      };
    },
  };
}
