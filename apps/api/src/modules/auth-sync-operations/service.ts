import type { AuthSyncOperationResponse } from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import type {
  AccessContextService,
  RequestAttribution,
} from '../../access/access-context-service.js';
import {
  accessContextService,
  AgentAccessDisabledError,
  OrganizationContextInvalidError,
} from '../../access/access-context-service.js';
import {
  authSyncOperationLifecycle,
  type AuthSyncOperation,
  type AuthSyncOperationLifecycle,
} from './operation-lifecycle.js';
import {
  AuthorizationError,
  NotFoundError,
  recordNotFound,
} from '../../errors/index.js';
import type { AuthenticatedPrincipal } from '../../ports/external-auth-access-token.js';

function notFound(): NotFoundError {
  return recordNotFound('operation');
}

function toSafeResponse(
  operation: AuthSyncOperation,
): AuthSyncOperationResponse {
  return {
    operationId: operation.id,
    action: operation.action,
    resourceType: operation.resourceType,
    resourceId: operation.resourceId,
    status: operation.status,
    errorCode: operation.lastErrorCode,
    createdAt: operation.createdAt.toISOString(),
    updatedAt: operation.updatedAt.toISOString(),
    statusChangedAt: operation.statusChangedAt.toISOString(),
    pollUrl: `/v1/auth-sync-operations/${operation.id}`,
  };
}

function isOperationOwner(
  operation: AuthSyncOperation,
  attribution: RequestAttribution,
): boolean {
  if (operation.attribution.authorityUserId !== attribution.authorityUserId) {
    return false;
  }
  const storedCaller = operation.attribution.caller;
  const requestCaller = attribution.caller;
  switch (requestCaller.type) {
    case 'user':
      return (
        storedCaller.type === 'user' &&
        storedCaller.userId === requestCaller.userId
      );
    case 'support':
      return (
        storedCaller.type === 'support' &&
        storedCaller.ref === requestCaller.ref
      );
    case 'agent':
      return (
        storedCaller.type === 'agent' && storedCaller.ref === requestCaller.ref
      );
    case 'app':
      return (
        storedCaller.type === 'app' && storedCaller.ref === requestCaller.ref
      );
  }
}

export interface AuthSyncOperationPollingService {
  get(
    principal: AuthenticatedPrincipal,
    operationId: string,
  ): Promise<AuthSyncOperationResponse>;
}

export function createAuthSyncOperationPollingService(input: {
  database: DatabaseRuntime['db'];
  accessContext?: AccessContextService;
  operationLifecycle?: AuthSyncOperationLifecycle;
}): AuthSyncOperationPollingService {
  const accessContext = input.accessContext ?? accessContextService;
  const operationLifecycle =
    input.operationLifecycle ?? authSyncOperationLifecycle;

  return {
    async get(principal, operationId) {
      const operation = await operationLifecycle.findById(
        input.database,
        operationId,
      );
      if (!operation) throw notFound();

      try {
        const identity = await accessContext.requireIdentity(
          input.database,
          principal,
        );
        if (isOperationOwner(operation, identity.attribution)) {
          return toSafeResponse(operation);
        }

        if (!operation.orgId || !principal.externalAuthOrgId) throw notFound();
        const organization = await accessContext.requireOrganization(
          input.database,
          principal,
        );
        if (
          organization.orgId !== operation.orgId ||
          organization.role !== 'admin'
        ) {
          throw notFound();
        }
        return toSafeResponse(operation);
      } catch (error) {
        // An operation the caller may not see is answered as one that does
        // not exist, whatever refused it. A failure to check -- the database
        // failing -- is no refusal, and stays the failure it is.
        if (
          error instanceof NotFoundError ||
          error instanceof AuthorizationError ||
          error instanceof OrganizationContextInvalidError ||
          error instanceof AgentAccessDisabledError
        ) {
          throw notFound();
        }
        throw error;
      }
    },
  };
}
