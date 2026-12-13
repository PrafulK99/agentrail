import { randomUUID } from 'node:crypto';

import { databaseHooks } from '../../ports/database-hooks.js';

import type { DatabaseExecutor, DatabaseRuntime } from '@agentrail/db';

import { auditWriter, type AuditWriter } from '../../audit/audit-writer.js';
import {
  authSyncOperationLifecycle,
  type AuthSyncOperationLifecycle,
} from '../auth-sync-operations/operation-lifecycle.js';
import {
  stopOrganizationRuns,
  type BrandVaultRunCanceller,
} from '../auth-sync-operations/stop-organization-runs.js';
import { enqueueSubscriptionClose } from '../auth-sync-operations/subscription-close-repository.js';
import type { IntegrationEventPublisher } from '../integrations/integration-events.js';
import { buildStatusChange } from '../../domain/lifecycle-fields.js';
import type { AuthEventType } from '@agentrail/contracts';
import type { AuthEventReceived } from './schema.js';
import { normalizeEmail } from '../../domain/normalize-email.js';
import { CANONICAL_UUID_PATTERN } from '../../domain/uuid.js';
import {
  ApplicationError,
  InvariantViolationError,
  type ApplicationErrorOptions,
} from '../../errors/index.js';
import type {
  ExternalAuthEventType,
  IdentityMirror,
  VerifiedExternalAuthEvent,
} from '../../ports/external-auth.js';
import { ExternalAuthAdapterError } from '../../ports/external-auth-error.js';
import { isVerifiedAuthEmailEvent } from '../../ports/auth-email.js';
import {
  authEmailIssuedEvent,
  type AuthEmailPublisher,
} from '../auth-emails/auth-email-events.js';
import type { RecordedAuthEvent } from '../../ports/journey-recorder.js';
import { journeyStepOf } from './journey-step.js';
import {
  completeEventReceipt,
  countOtherActiveAdminsForProjection,
  bindPendingOrganizationForProjection,
  demoteMembershipForProjection,
  findInvitationForProjection,
  findLatestReceiptForResource,
  findMembershipIdentityForProjection,
  findOrganizationForProjection,
  findPendingOrganizationByIdForProjection,
  findUserForProjection,
  listActiveAdminOrganizationsForUserProjection,
  lockInvitationForProjection,
  lockUserForProjection,
  lockMembershipForProjection,
  lockOrganizationForProjection,
  insertEventReceipt,
  transitionInvitationForProjection,
  transitionMembershipForProjection,
  transitionOrganizationForProjection,
  transitionUserForProjection,
  promoteMembershipForProjection,
} from './repository.js';

const AUTH_EVENT_NAME = 'argus/auth.event.received';
const AUTH_EVENT_SCHEMA_VERSION = 1;
const EXTERNAL_AUTH_ACTOR = 'external_auth_provider';
const EXTERNAL_AUTH_ATTRIBUTION = {
  caller: { type: 'external_auth', ref: EXTERNAL_AUTH_ACTOR },
  authorityUserId: null,
  authenticationMode: 'external_auth',
} as const;
const WEBHOOK_HANDOFF_TIMEOUT_MS_DEFAULT = 5_000;
const PROJECTION_LEASE_MS = 120_000;

const EVENT_TYPE_MAP: Record<ExternalAuthEventType, AuthEventType> = {
  'user.created': 'user_created',
  'user.updated': 'user_updated',
  'user.deleted': 'user_deleted',
  'organization.created': 'organization_created',
  'organization.updated': 'organization_updated',
  'organization.deleted': 'organization_deleted',
  'organization_membership.created': 'membership_created',
  'organization_membership.updated': 'membership_updated',
  'organization_membership.deleted': 'membership_deleted',
  'invitation.created': 'invitation_created',
  'invitation.resent': 'invitation_resent',
  'invitation.accepted': 'invitation_accepted',
  'invitation.revoked': 'invitation_revoked',
  'session.created': 'session_created',
  'session.revoked': 'session_revoked',
  'agent.registration.created': 'agent_registration_created',
  'agent.registration.claim.attempt.created':
    'agent_registration_claim_attempt_created',
  'agent.registration.claim.completed': 'agent_registration_claim_completed',
  'agent.registration.credential.issued':
    'agent_registration_credential_issued',
  'agent.registration.refreshed': 'agent_registration_refreshed',
  'agent.registration.organization.switched':
    'agent_registration_organization_switched',
};

export type { AuthEventType } from '@agentrail/contracts';

export type { AuthEventReceived };

export interface AuthEventPublisher {
  publish(
    event: AuthEventReceived,
  ): Promise<{ acceptedEventId: string | null }>;
}

export class InvalidWebhookError extends ApplicationError {
  readonly code = 'WEBHOOK_SIGNATURE_INVALID';
  readonly statusCode = 400;
  constructor(options?: ApplicationErrorOptions) {
    super(
      'The webhook signature is not valid. Send the event again with a valid signature.',
      options,
    );
  }
}

export class WebhookHandoffUnavailableError extends ApplicationError {
  readonly code = 'WEBHOOK_HANDOFF_UNAVAILABLE';
  readonly statusCode = 503;
  constructor(options?: ApplicationErrorOptions) {
    super(
      'Webhook events cannot be accepted right now. Send the event again later.',
      options,
    );
  }
}

interface ProjectionOutcome {
  readonly result: Exclude<AuthEventProjectionResult['result'], 'duplicate'>;
  readonly orgId: string | null;
  readonly resourceId: string | null;
  readonly correlationId: string | null;
}

export interface AuthEventProjectionResult {
  readonly result:
    | 'applied'
    | 'ignored_stale'
    | 'ignored_unmapped'
    | 'ignored_unsupported'
    | 'reconciliation_scheduled'
    | 'duplicate';
}

/**
 * Takes a journey step and returns at once: it reports its own failures, and
 * nothing it does can reach the webhook's answer.
 */
export type AuthJourneySteps = (step: RecordedAuthEvent) => void;

export interface AuthEventService {
  receiveWebhook(input: {
    payload: Uint8Array;
    signature: string;
  }): Promise<{ acknowledged: true; ignored: boolean }>;
  projectEvent(event: AuthEventReceived): Promise<AuthEventProjectionResult>;
}

interface AuthEventServiceDependencies {
  database: DatabaseRuntime['db'];
  externalAuth: Pick<IdentityMirror, 'verifyWebhook'>;
  publisher: AuthEventPublisher;
  /**
   * Where integrations are configured: told after an organization's deletion
   * commits, so its connections end.
   */
  integrations?: {
    publisher: Pick<IntegrationEventPublisher, 'organizationDeleted'>;
    /** Reports a failure kept as a value: a deletion integrations were not told of. */
    reportFailure: (error: Error) => void;
  };
  /** Where Agentrail records itself: told of each accepted journey step. */
  recordJourneyStep?: AuthJourneySteps;
  /**
   * Present where the API emails the codes and links WorkOS issues
   * (`AUTH_EMAIL_SENDER=customerio`). Absent, WorkOS emails them itself and
   * their events are acknowledged and dropped.
   */
  authEmails?: AuthEmailPublisher;
  audits?: AuditWriter;
  /** Where Brand Vault runs: cancels its runs when an organization is deleted. */
  cancelBrandVaultRuns?: BrandVaultRunCanceller;
  now?: () => Date;
  handoffTimeoutMs?: number;
  operations?: AuthSyncOperationLifecycle;
}

function resourceFromExternalEvent(event: VerifiedExternalAuthEvent) {
  const resource = event.resource;
  if ('resourceType' in resource && resource.resourceType === 'session') {
    return {
      resourceType: resource.resourceType,
      externalResourceId: resource.externalAuthId,
      externalUserId: resource.externalUserId,
      ...(resource.externalOrgId
        ? { externalOrgId: resource.externalOrgId }
        : {}),
      projection: {
        status: resource.status,
        impersonator: resource.impersonator,
      },
    };
  }
  if ('resourceType' in resource) {
    return {
      resourceType: resource.resourceType,
      externalResourceId: resource.externalAuthId,
      ...(resource.externalOrgId
        ? { externalOrgId: resource.externalOrgId }
        : {}),
      ...(resource.externalUserId
        ? { externalUserId: resource.externalUserId }
        : {}),
      projection: {
        ...(resource.status ? { status: resource.status } : {}),
        ...(resource.kind ? { kind: resource.kind } : {}),
      },
    };
  }
  if ('externalOrgId' in resource) {
    if ('externalUserId' in resource) {
      return {
        resourceType: 'membership' as const,
        externalResourceId: resource.externalAuthId,
        externalOrgId: resource.externalOrgId,
        externalUserId: resource.externalUserId,
        projection: {
          status: resource.status,
          role: resource.role,
        },
      };
    }
    return {
      resourceType: 'invitation' as const,
      externalResourceId: resource.externalAuthId,
      ...(resource.externalOrgId
        ? { externalOrgId: resource.externalOrgId }
        : {}),
      ...(resource.acceptedExternalUserId
        ? { externalUserId: resource.acceptedExternalUserId }
        : {}),
      projection: {
        status: resource.status,
        role: resource.role,
        email: resource.email,
        issuedAt: resource.issuedAt.toISOString(),
        expiresAt: resource.expiresAt.toISOString(),
      },
    };
  }
  if ('externalId' in resource) {
    return {
      resourceType: 'organization' as const,
      externalResourceId: resource.externalAuthId,
      projection: { externalId: resource.externalId, name: resource.name },
    };
  }
  return {
    resourceType: 'user' as const,
    externalResourceId: resource.externalAuthId,
    projection: {
      email: resource.email,
      emailVerified: resource.emailVerified,
    },
  };
}

export function toAuthEvent(
  event: VerifiedExternalAuthEvent,
  source: 'webhook' | 'events_api',
): AuthEventReceived {
  const resource = resourceFromExternalEvent(event);
  return {
    name: AUTH_EVENT_NAME,
    id: `auth:${event.externalEventId}`,
    // `resourceType` is derived from the resource's shape while `eventType`
    // comes from the provider's event name, and `VerifiedExternalAuthEvent`
    // models the two as independent fields -- so nothing here can prove the
    // pairing the schema's discriminated union requires.
    //
    // Both consumers check the pairing before acting on it. The Inngest
    // projector `safeParse`s and raises NonRetriableError; the reconciliation
    // loop parses each event and skips a rejected one, counting it so provider
    // drift surfaces rather than being filed as scheduled work.
    //
    // Parsing here instead would move the webhook failure into the request
    // handler and change its response, so the assertion stays confined to the
    // one point where the two uncorrelated facts meet. Removing it altogether
    // means giving the port a discriminated event union, which is a WorkOS
    // adapter change.
    data: {
      schemaVersion: AUTH_EVENT_SCHEMA_VERSION,
      externalEventId: event.externalEventId,
      eventType: EVENT_TYPE_MAP[event.eventType],
      source,
      eventCreatedAt: event.createdAt.toISOString(),
      resourceUpdatedAt: event.resource.updatedAt.toISOString(),
      ...resource,
    } as AuthEventReceived['data'],
  };
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new WebhookHandoffUnavailableError()),
      timeoutMs,
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(
          error instanceof Error
            ? error
            : new WebhookHandoffUnavailableError({ cause: error }),
        );
      },
    );
  });
}

function parseTimestamp(value: string): Date {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new InvariantViolationError(
      'Invalid internal external-auth event timestamp',
    );
  }
  return parsed;
}

function eventPrecedence(data: AuthEventReceived['data']): number {
  if (
    data.eventType === 'user_deleted' ||
    data.eventType === 'organization_deleted' ||
    data.eventType === 'membership_deleted' ||
    data.eventType === 'invitation_accepted'
  ) {
    return 30;
  }
  if (data.eventType === 'invitation_revoked') return 40;
  if (
    data.resourceType === 'user' &&
    data.eventType === 'user_updated' &&
    !data.projection.emailVerified
  ) {
    return 30;
  }
  if (
    data.resourceType === 'membership' &&
    data.eventType === 'membership_updated'
  ) {
    if (data.projection.status === 'inactive') return 30;
    if (data.projection.role === 'member') return 20;
  }
  return 0;
}

async function isStaleEvent(
  executor: DatabaseExecutor,
  input: {
    data: AuthEventReceived['data'];
    resourceType: 'user' | 'organization' | 'membership' | 'invitation';
    resourceId: string;
  },
) {
  const latest = await findLatestReceiptForResource(executor, {
    resourceType: input.resourceType,
    resourceId: input.resourceId,
    excludingEventId: input.data.externalEventId,
  });
  if (!latest) return false;
  const resourceUpdatedAt = parseTimestamp(input.data.resourceUpdatedAt);
  if (latest.resource_updated_at > resourceUpdatedAt) return true;
  if (latest.resource_updated_at.getTime() < resourceUpdatedAt.getTime())
    return false;
  const currentPrecedence = eventPrecedence(input.data);
  return (
    latest.event_precedence > currentPrecedence ||
    (latest.event_precedence === currentPrecedence &&
      latest.external_event_id > input.data.externalEventId)
  );
}

async function projectSessionLifecycle(
  transaction: DatabaseExecutor,
  data: Extract<AuthEventReceived['data'], { resourceType: 'session' }>,
  audits: AuditWriter,
): Promise<ProjectionOutcome> {
  const user = await findUserForProjection(transaction, data.externalUserId);
  const organization = data.externalOrgId
    ? await findOrganizationForProjection(transaction, data.externalOrgId)
    : undefined;
  const orgId = organization?.id ?? null;
  if (!user || !data.projection.impersonator) {
    return {
      orgId,
      resourceId: null,
      correlationId: null,
      result: user ? 'ignored_unsupported' : 'ignored_unmapped',
    };
  }
  await audits.append(transaction, {
    orgId,
    attribution: {
      caller: { type: 'support', ref: data.projection.impersonator.email },
      authorityUserId: user.id,
      authenticationMode: 'impersonated_user',
    },
    action: `external_auth.${data.eventType}`,
    resourceType: 'session',
    resourceRef: data.externalResourceId,
    metadata: { reason: data.projection.impersonator.reason },
    correlationId: null,
    dedupeKey: `auth-event:${data.externalEventId}`,
  });
  return {
    orgId,
    resourceId: null,
    correlationId: null,
    result: 'applied',
  };
}

async function projectAgentRegistrationLifecycle(
  transaction: DatabaseExecutor,
  data: Extract<
    AuthEventReceived['data'],
    { resourceType: 'agent_registration' }
  >,
  audits: AuditWriter,
): Promise<ProjectionOutcome> {
  const user = data.externalUserId
    ? await findUserForProjection(transaction, data.externalUserId)
    : undefined;
  const organization = data.externalOrgId
    ? await findOrganizationForProjection(transaction, data.externalOrgId)
    : undefined;
  const orgId = organization?.id ?? null;
  await audits.append(transaction, {
    orgId,
    attribution: user
      ? {
          caller: { type: 'agent', ref: data.externalResourceId },
          authorityUserId: user.id,
          authenticationMode: 'claimed_agent',
        }
      : EXTERNAL_AUTH_ATTRIBUTION,
    action: `external_auth.${data.eventType}`,
    resourceType: 'agent_registration',
    resourceRef: data.externalResourceId,
    metadata: {
      ...(data.projection.status ? { status: data.projection.status } : {}),
      ...(data.projection.kind ? { kind: data.projection.kind } : {}),
    },
    correlationId: null,
    dedupeKey: `auth-event:${data.externalEventId}`,
  });
  return {
    orgId,
    resourceId: null,
    correlationId: null,
    result: 'applied',
  };
}

function localProjectionResourceType(
  resourceType: AuthEventReceived['data']['resourceType'],
) {
  switch (resourceType) {
    case 'user':
    case 'organization':
    case 'membership':
    case 'invitation':
      return resourceType;
    case 'session':
    case 'agent_registration':
      return null;
  }
}

export function createAuthEventService({
  database,
  externalAuth,
  publisher,
  audits = auditWriter,
  now = () => new Date(),
  handoffTimeoutMs = WEBHOOK_HANDOFF_TIMEOUT_MS_DEFAULT,
  operations = authSyncOperationLifecycle,
  integrations,
  recordJourneyStep,
  authEmails,
  cancelBrandVaultRuns,
}: AuthEventServiceDependencies): AuthEventService {
  /**
   * Hands a verified event to Inngest within the webhook's bound. A handoff
   * that fails or that Inngest did not accept answers 503, so WorkOS sends
   * the event again.
   */
  async function handOff(
    published: Promise<{ acceptedEventId: string | null }>,
  ): Promise<void> {
    const accepted = await withTimeout(published, handoffTimeoutMs).catch(
      (error: unknown) => {
        if (error instanceof WebhookHandoffUnavailableError) throw error;
        throw new WebhookHandoffUnavailableError({ cause: error });
      },
    );
    if (!accepted.acceptedEventId) throw new WebhookHandoffUnavailableError();
  }

  /**
   * Lifted verbatim out of the projection transaction. The branch owns the four
   * values the receipt and the audit entry need and returns them instead of
   * mutating an enclosing scope. It takes the already-narrowed event data,
   * which is what the enclosing `if` used to provide.
   */
  async function projectUserEvent(
    transaction: DatabaseExecutor,
    data: Extract<AuthEventReceived['data'], { resourceType: 'user' }>,
    completedAt: Date,
  ): Promise<ProjectionOutcome> {
    let result: Exclude<AuthEventProjectionResult['result'], 'duplicate'> =
      'ignored_unmapped';
    const orgId: string | null = null;
    let resourceId: string | null = null;
    const correlationId: string | null = null;

    const user = await findUserForProjection(
      transaction,
      data.externalResourceId,
    );
    if (user) {
      resourceId = user.id;
      if (
        await isStaleEvent(transaction, {
          data,
          resourceType: data.resourceType,
          resourceId,
        })
      ) {
        result = 'ignored_stale';
      } else if (
        data.eventType === 'user_deleted' ||
        (data.eventType === 'user_updated' &&
          (!data.projection.emailVerified ||
            normalizeEmail(data.projection.email) !== user.email))
      ) {
        const lifecycle = buildStatusChange({
          status: 'disabled' as const,
          changedBy: null,
          now: completedAt,
        });
        result = (await transitionUserForProjection(transaction, {
          userId: user.id,
          lifecycle,
        }))
          ? 'applied'
          : 'ignored_stale';
        const organizations =
          await listActiveAdminOrganizationsForUserProjection(
            transaction,
            user.id,
          );
        for (const organization of organizations) {
          const lockedOrganization = await lockOrganizationForProjection(
            transaction,
            organization.orgId,
          );
          if (!lockedOrganization) continue;
          const otherAdmins = await countOtherActiveAdminsForProjection(
            transaction,
            { orgId: lockedOrganization.id, excludedUserId: user.id },
          );
          if (Number(otherAdmins.count) === 0) {
            await transitionOrganizationForProjection(transaction, {
              orgId: lockedOrganization.id,
              lifecycle,
            });
            await audits.append(transaction, {
              orgId: lockedOrganization.id,
              attribution: EXTERNAL_AUTH_ATTRIBUTION,
              action: 'organization.final_admin_identity_restricted',
              resourceType: 'organization',
              resourceId: lockedOrganization.id,
              metadata: {},
              correlationId: null,
            });
          }
        }
      } else {
        result = 'reconciliation_scheduled';
      }
    }
    return { result, orgId, resourceId, correlationId };
  }

  /**
   * Lifted verbatim out of the projection transaction. The branch owns the four
   * values the receipt and the audit entry need and returns them instead of
   * mutating an enclosing scope. It takes the already-narrowed event data,
   * which is what the enclosing `if` used to provide.
   */
  async function projectOrganizationEvent(
    transaction: DatabaseExecutor,
    data: Extract<AuthEventReceived['data'], { resourceType: 'organization' }>,
    completedAt: Date,
  ): Promise<ProjectionOutcome> {
    const resourceUpdatedAt = parseTimestamp(data.resourceUpdatedAt);
    let result: Exclude<AuthEventProjectionResult['result'], 'duplicate'> =
      'ignored_unmapped';
    let orgId: string | null = null;
    let resourceId: string | null = null;
    let correlationId: string | null = null;

    const organization = await findOrganizationForProjection(
      transaction,
      data.externalResourceId,
    );
    if (organization) {
      orgId = organization.id;
      resourceId = organization.id;
      if (
        await isStaleEvent(transaction, {
          data,
          resourceType: data.resourceType,
          resourceId,
        })
      ) {
        result = 'ignored_stale';
      } else if (data.eventType === 'organization_deleted') {
        result = (await transitionOrganizationForProjection(transaction, {
          orgId: organization.id,
          lifecycle: buildStatusChange({
            status: 'disabled' as const,
            changedBy: null,
            now: completedAt,
          }),
        }))
          ? 'applied'
          : 'ignored_stale';
        // Keyed by the subscription: a suspension that already queued its
        // close makes this one a no-op.
        await enqueueSubscriptionClose(
          transaction,
          organization.id,
          completedAt,
        );
        // Staleness was checked above; suspension can already have disabled it.
        await databaseHooks(transaction)?.beforeOrganizationDeletion(
          transaction,
          {
            orgId: organization.id,
            now: completedAt,
            changedBy: null,
            attribution: {
              caller: { type: 'external_auth', ref: data.externalEventId },
              authorityUserId: null,
              authenticationMode: 'external_auth',
            },
          },
        );
      } else if (
        data.eventType === 'organization_updated' &&
        data.projection.name === organization.name
      ) {
        const operation = await operations.findNonterminalByResource(
          transaction,
          { resourceType: 'organization', resourceId: organization.id },
        );
        if (
          operation?.action === 'organization_rename' &&
          operation.orgId === organization.id &&
          operation.attemptCount > 0 &&
          (operation.status === 'in_progress' ||
            operation.status === 'outcome_unknown') &&
          resourceUpdatedAt >= operation.statusChangedAt
        ) {
          const projectionLeaseToken = randomUUID();
          const claimed = await operations.claimForProjection(transaction, {
            operationId: operation.id,
            expectedUpdatedAt: operation.updatedAt,
            leaseToken: projectionLeaseToken,
            leaseExpiresAt: new Date(
              completedAt.getTime() + PROJECTION_LEASE_MS,
            ),
            now: completedAt,
          });
          if (
            claimed?.action === 'organization_rename' &&
            claimed.resourceId === organization.id
          ) {
            correlationId = claimed.id;
            await operations.markSucceeded(transaction, {
              operationId: claimed.id,
              leaseToken: projectionLeaseToken,
              changedBy: null,
              now: completedAt,
            });
            result = 'applied';
          } else {
            result = 'reconciliation_scheduled';
          }
        } else {
          result = 'reconciliation_scheduled';
        }
      } else {
        result = 'reconciliation_scheduled';
      }
    } else if (
      data.eventType === 'organization_created' &&
      data.projection.externalId !== null &&
      CANONICAL_UUID_PATTERN.test(data.projection.externalId)
    ) {
      const candidate = await findPendingOrganizationByIdForProjection(
        transaction,
        data.projection.externalId,
      );
      if (candidate) {
        await lockUserForProjection(transaction, candidate.created_by);
        const locked = await lockOrganizationForProjection(
          transaction,
          candidate.id,
        );
        if (locked?.status === 'pending_setup') {
          orgId = locked.id;
          resourceId = locked.id;
          const operation = await operations.findNonterminalByResource(
            transaction,
            { resourceType: 'organization', resourceId: locked.id },
          );
          if (
            operation?.action === 'organization_setup' &&
            operation.orgId === locked.id &&
            operation.attemptCount > 0 &&
            (operation.status === 'in_progress' ||
              operation.status === 'outcome_unknown') &&
            resourceUpdatedAt >= operation.statusChangedAt &&
            !(await isStaleEvent(transaction, {
              data,
              resourceType: data.resourceType,
              resourceId,
            }))
          ) {
            const projectionLeaseToken = randomUUID();
            const claimed = await operations.claimForProjection(transaction, {
              operationId: operation.id,
              expectedUpdatedAt: operation.updatedAt,
              leaseToken: projectionLeaseToken,
              leaseExpiresAt: new Date(
                completedAt.getTime() + PROJECTION_LEASE_MS,
              ),
              now: completedAt,
            });
            if (
              claimed?.action === 'organization_setup' &&
              claimed.resourceId === locked.id &&
              claimed.orgId === locked.id
            ) {
              correlationId = claimed.id;
              await bindPendingOrganizationForProjection(transaction, {
                orgId: locked.id,
                externalAuthId: data.externalResourceId,
                now: completedAt,
              });
              await operations.releaseProjectionLease(transaction, {
                operationId: claimed.id,
                leaseToken: projectionLeaseToken,
                nextAttemptAt: completedAt,
                now: completedAt,
              });
            }
          }
          result = 'reconciliation_scheduled';
        }
      }
    }
    return { result, orgId, resourceId, correlationId };
  }

  /**
   * Lifted verbatim out of the projection transaction. The branch owns the four
   * values the receipt and the audit entry need and returns them instead of
   * mutating an enclosing scope. It takes the already-narrowed event data,
   * which is what the enclosing `if` used to provide.
   */
  async function projectMembershipEvent(
    transaction: DatabaseExecutor,
    data: Extract<AuthEventReceived['data'], { resourceType: 'membership' }>,
    completedAt: Date,
  ): Promise<ProjectionOutcome> {
    const resourceUpdatedAt = parseTimestamp(data.resourceUpdatedAt);
    let result: Exclude<AuthEventProjectionResult['result'], 'duplicate'> =
      'ignored_unmapped';
    let orgId: string | null = null;
    let resourceId: string | null = null;
    let correlationId: string | null = null;

    const membershipMatch = await findMembershipIdentityForProjection(
      transaction,
      data.externalResourceId,
    );
    // The provider's membership must match the local identity on both sides
    // before anything is locked.
    if (
      !membershipMatch ||
      membershipMatch.org_external_auth_id !== data.externalOrgId ||
      membershipMatch.user_external_auth_id !== data.externalUserId
    ) {
      return {
        result: 'ignored_unmapped',
        orgId: null,
        resourceId: null,
        correlationId: null,
      };
    }
    await lockUserForProjection(transaction, membershipMatch.user_id);
    const organization = await lockOrganizationForProjection(
      transaction,
      membershipMatch.org_id,
    );
    const membership = await lockMembershipForProjection(
      transaction,
      membershipMatch.id,
    );
    if (!organization || !membership) {
      return {
        result: 'ignored_unmapped',
        orgId: null,
        resourceId: null,
        correlationId: null,
      };
    }
    orgId = membership.org_id;
    resourceId = membership.id;
    // A newer receipt for this membership already won; nothing here may write.
    if (
      await isStaleEvent(transaction, {
        data,
        resourceType: data.resourceType,
        resourceId,
      })
    ) {
      return { result: 'ignored_stale', orgId, resourceId, correlationId };
    }
    {
      {
        const projection = data.projection;
        const isInactive =
          data.eventType === 'membership_deleted' ||
          projection.status === 'inactive';
        const isDemotion =
          projection.status === 'active' && projection.role === 'member';
        const operation = await operations.findNonterminalByResource(
          transaction,
          { resourceType: 'membership', resourceId: membership.id },
        );
        const matchingAction = isInactive
          ? 'membership_deactivate'
          : isDemotion
            ? 'membership_demote'
            : projection.status === 'active' && projection.role === 'admin'
              ? 'membership_promote'
              : null;

        if ((isInactive || isDemotion) && membership.role === 'admin') {
          const otherAdmins = await countOtherActiveAdminsForProjection(
            transaction,
            {
              orgId: membership.org_id,
              excludedUserId: membership.user_id,
            },
          );
          if (Number(otherAdmins.count) === 0) {
            const disabled = await transitionOrganizationForProjection(
              transaction,
              {
                orgId: organization.id,
                lifecycle: buildStatusChange({
                  status: 'disabled',
                  changedBy: null,
                  now: completedAt,
                }),
              },
            );
            if (disabled) {
              await audits.append(transaction, {
                orgId: organization.id,
                attribution: EXTERNAL_AUTH_ATTRIBUTION,
                action: 'organization.final_admin_membership_restricted',
                resourceType: 'organization',
                resourceId: organization.id,
                metadata: {
                  providerMembershipStatus: isInactive
                    ? 'inactive'
                    : 'active_member',
                  localResolution: 'organization_disabled_membership_retained',
                },
                correlationId: operation?.id ?? null,
              });
            }
            result = disabled ? 'applied' : 'ignored_stale';
          } else if (isDemotion) {
            result = (await demoteMembershipForProjection(transaction, {
              membershipId: membership.id,
              lifecycle: buildStatusChange({
                status: 'active',
                changedBy: null,
                now: completedAt,
              }),
            }))
              ? 'applied'
              : 'ignored_stale';
          } else {
            result = (await transitionMembershipForProjection(transaction, {
              membershipId: membership.id,
              lifecycle: buildStatusChange({
                status: 'inactive',
                changedBy: null,
                now: completedAt,
              }),
            }))
              ? 'applied'
              : 'ignored_stale';
          }
        } else if (isInactive && membership.status === 'active') {
          result = (await transitionMembershipForProjection(transaction, {
            membershipId: membership.id,
            lifecycle: buildStatusChange({
              status: 'inactive',
              changedBy: null,
              now: completedAt,
            }),
          }))
            ? 'applied'
            : 'ignored_stale';
        } else {
          result = 'reconciliation_scheduled';
        }

        if (
          operation &&
          matchingAction !== null &&
          operation.action === matchingAction &&
          operation.orgId === membership.org_id &&
          operation.attemptCount > 0 &&
          (operation.status === 'in_progress' ||
            operation.status === 'outcome_unknown') &&
          resourceUpdatedAt >= operation.statusChangedAt
        ) {
          const projectionLeaseToken = randomUUID();
          const claimed = await operations.claimForProjection(transaction, {
            operationId: operation.id,
            expectedUpdatedAt: operation.updatedAt,
            leaseToken: projectionLeaseToken,
            leaseExpiresAt: new Date(
              completedAt.getTime() + PROJECTION_LEASE_MS,
            ),
            now: completedAt,
          });
          if (
            claimed?.action === matchingAction &&
            claimed.resourceId === membership.id &&
            claimed.orgId === membership.org_id
          ) {
            correlationId = claimed.id;
            if (
              matchingAction === 'membership_promote' &&
              membership.status === 'active' &&
              membership.role === 'member'
            ) {
              const promoted = await promoteMembershipForProjection(
                transaction,
                {
                  membershipId: membership.id,
                  lifecycle: buildStatusChange({
                    status: 'active',
                    changedBy: null,
                    now: completedAt,
                  }),
                },
              );
              if (!promoted) {
                throw new InvariantViolationError(
                  'Membership promotion projection lost its lock',
                );
              }
            }
            await operations.markSucceeded(transaction, {
              operationId: claimed.id,
              leaseToken: projectionLeaseToken,
              changedBy: null,
              now: completedAt,
            });
            result = 'applied';
          }
        }
      }
    }
    return { result, orgId, resourceId, correlationId };
  }

  /**
   * Lifted verbatim out of the projection transaction. The branch owns the four
   * values the receipt and the audit entry need and returns them instead of
   * mutating an enclosing scope. It takes the already-narrowed event data,
   * which is what the enclosing `if` used to provide.
   */
  async function projectInvitationEvent(
    transaction: DatabaseExecutor,
    data: Extract<AuthEventReceived['data'], { resourceType: 'invitation' }>,
    completedAt: Date,
  ): Promise<ProjectionOutcome> {
    const resourceUpdatedAt = parseTimestamp(data.resourceUpdatedAt);
    let result: Exclude<AuthEventProjectionResult['result'], 'duplicate'> =
      'ignored_unmapped';
    let orgId: string | null = null;
    let resourceId: string | null = null;
    let correlationId: string | null = null;

    const invitationMatch = await findInvitationForProjection(
      transaction,
      data.externalResourceId,
    );
    if (invitationMatch) {
      const organization = await lockOrganizationForProjection(
        transaction,
        invitationMatch.org_id,
      );
      const invitation = await lockInvitationForProjection(
        transaction,
        invitationMatch.id,
      );
      if (
        !invitation ||
        !organization ||
        (data.externalOrgId !== undefined &&
          organization.external_auth_id !== data.externalOrgId)
      ) {
        result = 'ignored_unmapped';
      } else {
        orgId = invitation.org_id;
        resourceId = invitation.id;
        if (
          await isStaleEvent(transaction, {
            data,
            resourceType: data.resourceType,
            resourceId,
          })
        ) {
          result = 'ignored_stale';
        } else if (data.eventType === 'invitation_revoked') {
          const transitioned = await transitionInvitationForProjection(
            transaction,
            {
              invitationId: invitation.id,
              lifecycle: buildStatusChange({
                status: 'revoked' as const,
                changedBy: null,
                now: completedAt,
              }),
            },
          );
          result = transitioned ? 'applied' : 'reconciliation_scheduled';
          const operation = await operations.findNonterminalByResource(
            transaction,
            { resourceType: 'invitation', resourceId: invitation.id },
          );
          if (
            operation &&
            (transitioned !== undefined ||
              invitation.status === 'revoked' ||
              invitation.status === 'declined') &&
            (operation.action === 'invitation_revoke' ||
              operation.action === 'invitation_decline') &&
            operation.orgId === invitation.org_id &&
            operation.attemptCount > 0 &&
            (operation.status === 'in_progress' ||
              operation.status === 'outcome_unknown') &&
            resourceUpdatedAt >= operation.statusChangedAt
          ) {
            const projectionLeaseToken = randomUUID();
            const claimed = await operations.claimForProjection(transaction, {
              operationId: operation.id,
              expectedUpdatedAt: operation.updatedAt,
              leaseToken: projectionLeaseToken,
              leaseExpiresAt: new Date(
                completedAt.getTime() + PROJECTION_LEASE_MS,
              ),
              now: completedAt,
            });
            if (
              claimed &&
              (claimed.action === 'invitation_revoke' ||
                claimed.action === 'invitation_decline') &&
              claimed.resourceId === invitation.id
            ) {
              correlationId = claimed.id;
              await operations.markSucceeded(transaction, {
                operationId: claimed.id,
                leaseToken: projectionLeaseToken,
                changedBy: null,
                now: completedAt,
              });
              result = 'applied';
            }
          }
        } else {
          result = 'reconciliation_scheduled';
        }
      }
    }
    return { result, orgId, resourceId, correlationId };
  }

  return {
    async receiveWebhook(input) {
      let verified: Awaited<ReturnType<IdentityMirror['verifyWebhook']>>;
      try {
        verified = await externalAuth.verifyWebhook(input);
      } catch (error) {
        // A failure that is not the adapter's own is a defect here.
        if (!(error instanceof ExternalAuthAdapterError)) throw error;
        if (error.kind === 'invalid_signature') {
          throw new InvalidWebhookError({ cause: error });
        }
        throw new WebhookHandoffUnavailableError({ cause: error });
      }
      if (!verified) return { acknowledged: true, ignored: true };
      if (isVerifiedAuthEmailEvent(verified)) {
        if (!authEmails) return { acknowledged: true, ignored: true };
        await handOff(authEmails.publish(authEmailIssuedEvent(verified)));
        return { acknowledged: true, ignored: false };
      }
      await handOff(publisher.publish(toAuthEvent(verified, 'webhook')));
      // After the handoff: a delivery that failed comes again, and it is
      // recorded then.
      const step = journeyStepOf(verified);
      if (step !== null) recordJourneyStep?.(step);
      return { acknowledged: true, ignored: false };
    },

    async projectEvent(event) {
      const eventCreatedAt = parseTimestamp(event.data.eventCreatedAt);
      const resourceUpdatedAt = parseTimestamp(event.data.resourceUpdatedAt);
      const projected = await database
        .transaction()
        .execute(async (transaction) => {
          const receipt = await insertEventReceipt(transaction, {
            externalEventId: event.data.externalEventId,
            eventType: event.data.eventType,
            eventCreatedAt,
            resourceUpdatedAt,
            eventPrecedence: eventPrecedence(event.data),
          });
          if (!receipt) return { result: 'duplicate' } as const;

          const completedAt = now();
          const resourceType = event.data.resourceType;

          const { result, orgId, resourceId, correlationId } =
            event.data.resourceType === 'user'
              ? await projectUserEvent(transaction, event.data, completedAt)
              : event.data.resourceType === 'organization'
                ? await projectOrganizationEvent(
                    transaction,
                    event.data,
                    completedAt,
                  )
                : event.data.resourceType === 'membership'
                  ? await projectMembershipEvent(
                      transaction,
                      event.data,
                      completedAt,
                    )
                  : event.data.resourceType === 'invitation'
                    ? await projectInvitationEvent(
                        transaction,
                        event.data,
                        completedAt,
                      )
                    : event.data.resourceType === 'session'
                      ? await projectSessionLifecycle(
                          transaction,
                          event.data,
                          audits,
                        )
                      : await projectAgentRegistrationLifecycle(
                          transaction,
                          event.data,
                          audits,
                        );

          const localResourceType = localProjectionResourceType(resourceType);

          await completeEventReceipt(transaction, {
            externalEventId: event.data.externalEventId,
            result,
            orgId,
            resourceType: resourceId ? localResourceType : null,
            resourceId,
          });
          if (resourceId && localResourceType) {
            await audits.append(transaction, {
              orgId,
              attribution: EXTERNAL_AUTH_ATTRIBUTION,
              action: 'external_auth.event_projected',
              resourceType: localResourceType,
              resourceId,
              metadata: { result, eventType: event.data.eventType },
              correlationId,
            });
          }
          return {
            result,
            deletedOrgId:
              event.data.eventType === 'organization_deleted' &&
              result === 'applied'
                ? orgId
                : null,
          };
        });
      if (projected.result === 'duplicate') return projected;
      // Its queued and running jobs stop as support's delete stops them,
      // after the commit: the stop runs its own transaction and then tells
      // Brand Vault's functions to cancel.
      if (projected.deletedOrgId)
        await stopOrganizationRuns(
          {
            database,
            audits,
            now,
            ...(cancelBrandVaultRuns ? { cancelBrandVaultRuns } : {}),
          },
          {
            orgId: projected.deletedOrgId,
            operatorRef: `external_auth:${event.data.externalEventId}`,
            reasonCode: 'customer_request',
            ticketRef: null,
            recordWhenEmpty: false,
          },
        );
      // After the commit, never inside it: a network call must not hold the
      // projection's transaction or outlive a deletion that rolled back. A
      // send that fails is reported and the deletion stands; its connections
      // stay connected, the window notifications accept.
      if (projected.deletedOrgId && integrations) {
        try {
          await integrations.publisher.organizationDeleted(
            projected.deletedOrgId,
          );
        } catch (error: unknown) {
          integrations.reportFailure(
            new OrganizationDeletionNotAnnouncedError(projected.deletedOrgId, {
              cause: error,
            }),
          );
        }
      }
      return { result: projected.result };
    },
  };
}

/** A deleted organization whose integrations were not told to end. */
export class OrganizationDeletionNotAnnouncedError extends Error {
  override readonly name = 'OrganizationDeletionNotAnnouncedError';

  constructor(
    readonly orgId: string,
    options: { cause: unknown },
  ) {
    super(
      "Announcing an organization's deletion to integrations failed: its connections stay connected",
      options,
    );
  }
}
