import { createHash, randomBytes, randomUUID } from 'node:crypto';

import type {
  AuthSyncOperationPendingResponse,
  AuthSyncOperationResponse,
  OrganizationBootstrapResponse,
  OrganizationCreateRequest,
  CurrentUserOrganizationListResponse,
  OrganizationRenameRequest,
  OrganizationResponse,
  PaginationQuery,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import { ExternalAuthAdapterError } from '../../ports/external-auth-error.js';
import { classifyExternalAuthMutationError } from '../auth-sync-operations/provider-error-policy.js';
import { scheduleExternalAuthRecovery } from '../auth-sync-operations/retry-policy.js';
import {
  authSyncOperationLifecycle,
  type AuthSyncOperation,
  type AuthSyncOperationLifecycle,
} from '../auth-sync-operations/operation-lifecycle.js';
import {
  authSyncOperationPendingResponse,
  authSyncOperationResponse,
} from '../auth-sync-operations/operation-response.js';
import {
  assertReplayMatches,
  isExpectedReplayAccessDenial,
} from '../auth-sync-operations/idempotency-replay.js';
import { auditWriter, type AuditWriter } from '../../audit/audit-writer.js';
import {
  companyNameOf,
  normalizeWebsite,
} from '../../domain/normalize-website.js';
import {
  hasSignupAdmission,
  InviteCodeRequiredError,
} from './signup-admission.js';
import { insertWorkspaceTagVocabulary } from '../tags/workspace-seeding-repository.js';
import {
  websiteSavedEvent,
  type GettingInRequestedPublisher,
} from '../brand-vaults/index.js';
import {
  decodeTimestampIdCursor,
  encodeTimestampIdCursor,
} from '../../domain/keyset-cursor.js';
import {
  AuthorizationError,
  ConflictError,
  TerminalThirdPartyError,
  type ApplicationErrorOptions,
} from '../../errors/index.js';
import type {
  AccessContextService,
  IdentityContext,
} from '../../access/access-context-service.js';
import { accessContextService } from '../../access/access-context-service.js';
import type { IdentityDirectory } from '../../ports/external-auth.js';
import {
  activateOrganization,
  findOrganizationBootstrap,
  findOrganizationByCreator,
  findActiveOrganizationById,
  insertCreatorMembership,
  insertInitialWorkspace,
  insertPendingOrganization,
  lockOrganization,
  lockUserForOrganizationSetup,
  listCurrentUserOrganizationsPage,
  renameActiveOrganization,
  requestOrganizationLifecycleLock,
} from './repository.js';
import {
  newWorkspaceStorage,
  type NewWorkspaceStorageSettings,
} from '../workspaces/storage-defaults.js';

const ORGANIZATION_RESOURCE = 'organization';
const ORGANIZATION_SETUP_ACTION = 'organization_setup';
const ORGANIZATION_SETUP_RESERVED = 'organization.setup_reserved';
const ORGANIZATION_SETUP_ACTIVATED = 'organization.setup_activated';
const ORGANIZATION_RENAMED = 'organization.renamed';
const ORGANIZATION_RENAME_ACTION = 'organization_rename';
const LEASE_DURATION_MS = 30_000;
const RECOVERY_DELAY_MS = 60_000;
const ORGANIZATION_SETUP_INCOMPLETE_MESSAGE =
  'Your organization was created, but it could not be loaded. Reload the page to continue.';
const ORGANIZATION_UNAVAILABLE_MESSAGE =
  'This organization is no longer available. Reload the page and try again.';

interface OrganizationServiceDependencies {
  database: DatabaseRuntime['db'];
  externalAuth: Pick<
    IdentityDirectory,
    | 'getOrganizationByExternalId'
    | 'createOrganization'
    | 'listMemberships'
    | 'createMembership'
    | 'updateOrganization'
  >;
  /**
   * Whether creating an organization asks for an invite code: a person must
   * have been let in first.
   */
  inviteCodeRequired: boolean;
  /** Where the initial workspace keeps its raw events and journeys (`newWorkspaceStorage`). */
  rawPipeline: NewWorkspaceStorageSettings;
  /**
   * Asks for getting in once the workspace is active: the
   * product discovery agent signs up to the website just typed.
   */
  gettingIn: GettingInRequestedPublisher;
  operations?: AuthSyncOperationLifecycle;
  audits?: AuditWriter;
  accessContext?: AccessContextService;
  now?: () => Date;
  randomUuid?: () => string;
  /**
   * Logs and reports a failure the answer does not show: a change saved here
   * that the identity provider refused for good. The client is told the sync
   * failed; only a person can fix why.
   */
  reportFailure: (error: Error) => void;
  ingestionKey?: () => string;
}

/**
 * What setup stores: the request's website and the names derived from it. The
 * replay hash covers the derived names, so a replay of the same website
 * matches.
 */
interface OrganizationSetupInput {
  readonly name: string;
  readonly initialWorkspace: {
    readonly name: string;
    readonly websiteUrl: string;
  };
}

function requestHash(input: OrganizationSetupInput): Buffer {
  return createHash('sha256').update(JSON.stringify(input)).digest();
}

function pendingResponse(
  operation: AuthSyncOperation,
): AuthSyncOperationPendingResponse {
  return authSyncOperationPendingResponse(operation);
}

function redactedResponse(
  operation: AuthSyncOperation,
): AuthSyncOperationResponse {
  return authSyncOperationResponse(operation);
}

function throwFailedSetup(options?: ApplicationErrorOptions): never {
  throw new TerminalThirdPartyError(
    'Your organization could not be set up. Try again, or contact support if it keeps happening.',
    options,
  );
}

/**
 * Domain outcomes. The previous shape paired a status union with a body union
 * as an uncorrelated product, so a pending status alongside a bootstrap body
 * was representable and nothing checked the pairing. These members correlate
 * the two.
 */
export type OrganizationCreateOutcome =
  | {
      readonly kind: 'created';
      readonly organization: OrganizationBootstrapResponse;
    }
  | { readonly kind: 'replayed'; readonly operation: AuthSyncOperationResponse }
  | {
      readonly kind: 'pending';
      readonly operation: AuthSyncOperationPendingResponse;
    };

/**
 * A page of the person's organizations. `agentAccess` is for the agent tool
 * (`organizations_list`); the web's switcher shows no such state, so its
 * route leaves it out.
 */
export interface CurrentUserOrganizationPage {
  readonly items: readonly (CurrentUserOrganizationListResponse['items'][number] & {
    readonly agentAccess: boolean;
  })[];
  readonly nextCursor: string | null;
}

export interface OrganizationService {
  create(
    identity: IdentityContext,
    input: OrganizationCreateRequest,
    idempotencyKey: string,
  ): Promise<OrganizationCreateOutcome>;
  listCurrentUserOrganizations(
    identity: IdentityContext,
    query: PaginationQuery,
  ): Promise<CurrentUserOrganizationPage>;
  rename(
    identity: IdentityContext,
    orgId: string,
    input: OrganizationRenameRequest,
    idempotencyKey: string,
  ): Promise<OrganizationResponse | AuthSyncOperationResponse>;
}

export function createOrganizationService({
  database,
  externalAuth,
  inviteCodeRequired,
  rawPipeline,
  gettingIn,
  operations = authSyncOperationLifecycle,
  audits = auditWriter,
  accessContext = accessContextService,
  now = () => new Date(),
  randomUuid = randomUUID,
  ingestionKey = () => randomBytes(32).toString('base64url'),
  reportFailure,
}: OrganizationServiceDependencies): OrganizationService {
  const renewExternalCallLease = (
    operation: AuthSyncOperation,
    leaseToken: string,
  ) => {
    const renewedAt = now();
    return operations.renewLease(database, {
      operationId: operation.id,
      leaseToken,
      leaseExpiresAt: new Date(renewedAt.getTime() + LEASE_DURATION_MS),
      now: renewedAt,
    });
  };

  return {
    async create(identity, rawInput, idempotencyKey) {
      const website = normalizeWebsite(rawInput.initialWorkspace.websiteUrl);
      // Refused here, before any write or identity-provider call, when the
      // host gives no name (`co.uk`).
      const name = companyNameOf(website.normalizedDomain);
      const input: OrganizationSetupInput = {
        name,
        initialWorkspace: { name, websiteUrl: website.websiteUrl },
      };
      const replay = await operations.findReplayCandidate(database, {
        action: ORGANIZATION_SETUP_ACTION,
        attribution: identity.attribution,
        idempotencyKey,
      });
      if (replay) {
        assertReplayMatches(replay, {
          orgId: replay.resourceId,
          action: ORGANIZATION_SETUP_ACTION,
          resourceType: ORGANIZATION_RESOURCE,
          resourceId: replay.resourceId,
          requestHash: requestHash(input),
        });
        if (replay.status === 'failed') throwFailedSetup();
        if (replay.status !== 'succeeded') {
          return {
            kind: 'pending',
            operation: authSyncOperationPendingResponse(replay),
          };
        }
        const reopened = await findOrganizationBootstrap(database, {
          orgId: replay.resourceId,
          userId: identity.userId,
        });
        if (!reopened) {
          return {
            kind: 'replayed',
            operation: authSyncOperationResponse(replay),
          };
        }
        // Again on a replay: the first request's send may have failed after
        // its commit. The event's id keeps one, and getting in opens nothing
        // once the workspace has a row.
        await gettingIn.publish(
          websiteSavedEvent({
            orgId: reopened.orgId,
            workspaceId: reopened.workspaceId,
          }),
        );
        return {
          kind: 'created',
          organization: {
            organization: {
              id: reopened.orgId,
              name: reopened.orgName,
            },
            workspace: {
              id: reopened.workspaceId,
              orgId: reopened.orgId,
              name: reopened.workspaceName,
              websiteUrl: reopened.websiteUrl,
              normalizedDomain: reopened.normalizedDomain,
              ingestionKey: reopened.ingestionKey,
            },
            authSync: 'converged',
            operationId: replay.id,
          },
        };
      }
      const changedAt = now();
      const leaseToken = randomUuid();
      const leaseExpiresAt = new Date(changedAt.getTime() + LEASE_DURATION_MS);
      const reservation = await database.transaction().execute(async (tx) => {
        const user = await lockUserForOrganizationSetup(tx, identity.userId);
        if (!user || user.status !== 'active') {
          throw new AuthorizationError(
            'Your account is not active, so you cannot create an organization. Contact support for help.',
          );
        }
        const existing = await findOrganizationByCreator(tx, identity.userId);
        let organization = existing;
        let workspace;
        if (!organization) {
          // Checked under the person's lock, before anything is written or
          // sent to the identity provider. An organization already begun is
          // finished without a code, however the setting has changed since.
          if (
            inviteCodeRequired &&
            !(await hasSignupAdmission(tx, identity.userId))
          ) {
            throw new InviteCodeRequiredError();
          }
          organization = await insertPendingOrganization(tx, {
            name: input.name,
            createdBy: identity.userId,
            now: changedAt,
          });
          workspace = await insertInitialWorkspace(tx, {
            orgId: organization.id,
            name: input.initialWorkspace.name,
            websiteUrl: website.websiteUrl,
            normalizedDomain: website.normalizedDomain,
            ingestionKey: ingestionKey(),
            createdBy: identity.userId,
            now: changedAt,
            storage: newWorkspaceStorage(tx, rawPipeline, changedAt),
          });
          await insertWorkspaceTagVocabulary(tx, {
            orgId: organization.id,
            workspaceId: workspace.id,
            now: changedAt,
          });
        }
        const operationInput = {
          orgId: organization.id,
          action: ORGANIZATION_SETUP_ACTION,
          resourceType: ORGANIZATION_RESOURCE,
          resourceId: organization.id,
          attribution: identity.attribution,
          idempotencyKey,
          requestHash: requestHash(input),
          leaseToken,
          leaseExpiresAt,
          now: changedAt,
        } as const;
        const replay = await operations.findReplay(tx, operationInput);
        if (existing && !replay) {
          throw new ConflictError(
            'You have already started creating an organization. Reload the page to continue setting it up.',
          );
        }
        const operation =
          replay ?? (await operations.reserveOperation(tx, operationInput));
        if (!existing) {
          await audits.append(tx, {
            orgId: organization.id,
            attribution: identity.attribution,
            action: ORGANIZATION_SETUP_RESERVED,
            resourceType: ORGANIZATION_RESOURCE,
            resourceId: organization.id,
            metadata: {},
            correlationId: operation.id,
          });
        }
        return { organization, workspace, operation };
      });

      if (reservation.operation.status === 'succeeded') {
        const reopened = await findOrganizationBootstrap(database, {
          orgId: reservation.organization.id,
          userId: identity.userId,
        });
        if (!reopened)
          throw new ConflictError(ORGANIZATION_SETUP_INCOMPLETE_MESSAGE);
        return {
          kind: 'created',
          organization: {
            organization: {
              id: reopened.orgId,
              name: reopened.orgName,
            },
            workspace: {
              id: reopened.workspaceId,
              orgId: reopened.orgId,
              name: reopened.workspaceName,
              websiteUrl: reopened.websiteUrl,
              normalizedDomain: reopened.normalizedDomain,
              ingestionKey: reopened.ingestionKey,
            },
            authSync: 'converged',
            operationId: reservation.operation.id,
          },
        };
      }
      if (reservation.operation.status === 'failed') {
        throwFailedSetup();
      }
      if (reservation.operation.leaseToken !== leaseToken) {
        return {
          kind: 'pending',
          operation: pendingResponse(reservation.operation),
        };
      }

      const startedAt = now();
      let operation = await operations.markStarted(database, {
        operationId: reservation.operation.id,
        leaseToken,
        nextAttemptAt: new Date(startedAt.getTime() + RECOVERY_DELAY_MS),
        now: startedAt,
      });

      try {
        operation = await renewExternalCallLease(operation, leaseToken);
        let externalOrganization =
          await externalAuth.getOrganizationByExternalId(
            reservation.organization.id,
          );
        if (!externalOrganization) {
          operation = await renewExternalCallLease(operation, leaseToken);
          externalOrganization = await externalAuth.createOrganization({
            externalId: reservation.organization.id,
            name: reservation.organization.name,
          });
        }
        if (externalOrganization.externalId !== reservation.organization.id) {
          throw new ExternalAuthAdapterError('contract_mismatch');
        }

        operation = await renewExternalCallLease(operation, leaseToken);
        const memberships = await externalAuth.listMemberships({
          externalOrgId: externalOrganization.externalAuthId,
          externalUserId: identity.principal.authority.externalAuthUserId,
          statuses: ['active', 'inactive', 'pending'],
        });
        if (memberships.length > 1) {
          throw new ExternalAuthAdapterError('contract_mismatch');
        }
        let externalMembership = memberships[0];
        if (!externalMembership) {
          operation = await renewExternalCallLease(operation, leaseToken);
          externalMembership = await externalAuth.createMembership({
            externalOrgId: externalOrganization.externalAuthId,
            externalUserId: identity.principal.authority.externalAuthUserId,
            role: 'admin',
          });
        }
        if (
          externalMembership.externalOrgId !==
            externalOrganization.externalAuthId ||
          externalMembership.externalUserId !==
            identity.principal.authority.externalAuthUserId ||
          externalMembership.role !== 'admin' ||
          externalMembership.status !== 'active'
        ) {
          throw new ExternalAuthAdapterError('contract_mismatch');
        }

        const finalizedAt = now();
        await database.transaction().execute(async (tx) => {
          await lockUserForOrganizationSetup(tx, identity.userId);
          const lockedOrganization = await lockOrganization(
            tx,
            reservation.organization.id,
          );
          if (!lockedOrganization) {
            throw new ConflictError(
              'Your organization changed while it was being set up. Reload the page and try again.',
            );
          }
          const membership = await insertCreatorMembership(tx, {
            externalAuthId: externalMembership.externalAuthId,
            orgId: lockedOrganization.id,
            userId: identity.userId,
            now: finalizedAt,
          });
          if (!membership) {
            throw new ConflictError(
              'You could not be added as an Admin of your new organization. Contact support for help.',
            );
          }
          const activated = await activateOrganization(tx, {
            orgId: lockedOrganization.id,
            externalAuthId: externalOrganization.externalAuthId,
            changedBy: identity.userId,
            now: finalizedAt,
          });
          if (!activated) {
            throw new ConflictError(
              'Your organization could not be set up. Reload the page and try again.',
            );
          }
          await operations.markSucceeded(tx, {
            operationId: operation.id,
            leaseToken,
            changedBy: identity.userId,
            now: finalizedAt,
          });
          await audits.append(tx, {
            orgId: lockedOrganization.id,
            attribution: identity.attribution,
            action: ORGANIZATION_SETUP_ACTIVATED,
            resourceType: ORGANIZATION_RESOURCE,
            resourceId: lockedOrganization.id,
            metadata: {},
            correlationId: operation.id,
          });
        });
      } catch (error) {
        if (error instanceof ExternalAuthAdapterError) {
          const disposition = classifyExternalAuthMutationError(error, {
            retryAfterMs: RECOVERY_DELAY_MS,
          });
          if (disposition.type === 'terminal') {
            operation = await operations.markFailed(database, {
              operationId: operation.id,
              leaseToken,
              errorCode: disposition.errorCode,
              changedBy: identity.userId,
              now: now(),
            });
            throwFailedSetup({ cause: error });
          }
          const retryAt = now();
          operation = await scheduleExternalAuthRecovery({
            database,
            operations,
            operation,
            leaseToken,
            disposition,
            now: retryAt,
          });
          return { kind: 'pending', operation: pendingResponse(operation) };
        }
        throw error;
      }

      const reopened = await findOrganizationBootstrap(database, {
        orgId: reservation.organization.id,
        userId: identity.userId,
      });
      if (!reopened)
        throw new ConflictError(ORGANIZATION_SETUP_INCOMPLETE_MESSAGE);
      // After the activating commit. Setup recovery activates a workspace
      // the other way and sends the same id, so Inngest keeps one.
      await gettingIn.publish(
        websiteSavedEvent({
          orgId: reopened.orgId,
          workspaceId: reopened.workspaceId,
        }),
      );
      return {
        kind: 'created',
        organization: {
          organization: {
            id: reopened.orgId,
            name: reopened.orgName,
          },
          workspace: {
            id: reopened.workspaceId,
            orgId: reopened.orgId,
            name: reopened.workspaceName,
            websiteUrl: reopened.websiteUrl,
            normalizedDomain: reopened.normalizedDomain,
            ingestionKey: reopened.ingestionKey,
          },
          authSync: 'converged',
          operationId: operation.id,
        },
      };
    },

    async listCurrentUserOrganizations(identity, query) {
      const cursor = decodeTimestampIdCursor(
        'current_user_organizations',
        query.cursor,
      );
      const rows = await listCurrentUserOrganizationsPage(database, {
        userId: identity.userId,
        ...(cursor ? { cursor } : {}),
        limit: query.limit + 1,
      });
      const hasMore = rows.length > query.limit;
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);
      return {
        items: page.map((row) => ({
          id: row.orgId,
          name: row.name,
          role: row.role,
          normalizedDomain: row.normalizedDomain,
          agentAccess: row.agentAccessEnabled,
        })),
        nextCursor:
          hasMore && last
            ? encodeTimestampIdCursor('current_user_organizations', {
                createdAt: last.membershipCreatedAt,
                id: last.membershipId,
              })
            : null,
      };
    },

    async rename(identity, orgId, input, idempotencyKey) {
      const changedAt = now();
      const leaseToken = randomUuid();
      const operationInput = {
        orgId,
        action: ORGANIZATION_RENAME_ACTION,
        resourceType: ORGANIZATION_RESOURCE,
        resourceId: orgId,
        attribution: identity.attribution,
        idempotencyKey,
        requestHash: createHash('sha256')
          .update(JSON.stringify({ orgId, name: input.name }))
          .digest(),
        leaseToken,
        leaseExpiresAt: new Date(changedAt.getTime() + LEASE_DURATION_MS),
        now: changedAt,
      } as const;
      const replay = await operations.findReplay(database, operationInput);
      if (replay) {
        try {
          const access = await accessContext.requireOrganization(
            database,
            identity.principal,
            orgId,
          );
          accessContext.requireAdmin(access);
        } catch (error) {
          if (!isExpectedReplayAccessDenial(error)) throw error;
          return redactedResponse(replay);
        }
        const organization = await findActiveOrganizationById(database, orgId);
        if (!organization) {
          throw new ConflictError(ORGANIZATION_UNAVAILABLE_MESSAGE);
        }
        return {
          organization: {
            id: organization.id,
            name: organization.name,
          },
          authSync:
            replay.status === 'succeeded'
              ? 'converged'
              : replay.status === 'failed'
                ? 'failed'
                : 'pending',
          operationId: replay.id,
        };
      }

      const access = await accessContext.requireOrganization(
        database,
        identity.principal,
        orgId,
      );
      accessContext.requireAdmin(access);
      const reservation = await database.transaction().execute(async (tx) => {
        const locked = await requestOrganizationLifecycleLock(tx, orgId);
        if (!locked) throw new ConflictError(ORGANIZATION_UNAVAILABLE_MESSAGE);
        const operation = await operations.reserveOperation(tx, operationInput);
        const renamed = await renameActiveOrganization(tx, {
          orgId,
          name: input.name,
          now: changedAt,
        });
        if (!renamed) throw new ConflictError(ORGANIZATION_UNAVAILABLE_MESSAGE);
        await audits.append(tx, {
          orgId,
          attribution: identity.attribution,
          action: ORGANIZATION_RENAMED,
          resourceType: ORGANIZATION_RESOURCE,
          resourceId: orgId,
          metadata: {},
          correlationId: operation.id,
        });
        return { operation, renamed };
      });
      const startedAt = now();
      let operation = await operations.markStarted(database, {
        operationId: reservation.operation.id,
        leaseToken,
        nextAttemptAt: new Date(startedAt.getTime() + RECOVERY_DELAY_MS),
        now: startedAt,
      });
      try {
        operation = await renewExternalCallLease(operation, leaseToken);
        const external = await externalAuth.updateOrganization({
          externalAuthId: access.externalAuthOrgId,
          name: input.name,
        });
        if (
          external.externalAuthId !== access.externalAuthOrgId ||
          external.name !== input.name
        ) {
          throw new ExternalAuthAdapterError('contract_mismatch');
        }
        operation = await operations.markSucceeded(database, {
          operationId: operation.id,
          leaseToken,
          changedBy: identity.userId,
          now: now(),
        });
      } catch (error) {
        if (error instanceof ExternalAuthAdapterError) {
          const disposition = classifyExternalAuthMutationError(error, {
            retryAfterMs: RECOVERY_DELAY_MS,
          });
          if (disposition.type === 'terminal') {
            operation = await operations.markFailed(database, {
              operationId: operation.id,
              leaseToken,
              errorCode: disposition.errorCode,
              changedBy: identity.userId,
              now: now(),
            });
            reportFailure(error);
          } else {
            const retryAt = now();
            operation = await scheduleExternalAuthRecovery({
              database,
              operations,
              operation,
              leaseToken,
              disposition,
              now: retryAt,
            });
          }
        } else {
          throw error;
        }
      }
      const organization = await findActiveOrganizationById(database, orgId);
      if (!organization)
        throw new ConflictError(ORGANIZATION_UNAVAILABLE_MESSAGE);
      return {
        organization: {
          id: organization.id,
          name: organization.name,
        },
        authSync:
          operation.status === 'succeeded'
            ? 'converged'
            : operation.status === 'failed'
              ? 'failed'
              : 'pending',
        operationId: operation.id,
      };
    },
  };
}
