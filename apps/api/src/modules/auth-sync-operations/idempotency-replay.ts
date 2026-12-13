import type { AuthSyncAction, AuthSyncResource } from '@agentrail/contracts';

import {
  AdminRequiredError,
  OrganizationContextInvalidError,
} from '../../access/access-context-service.js';
import { AuthorizationError, NotFoundError } from '../../errors/index.js';
import {
  IdempotencyKeyReusedError,
  type AuthSyncOperation,
} from './operation-lifecycle.js';

export interface ExpectedReplay {
  readonly orgId: string | null;
  readonly action: AuthSyncAction;
  readonly resourceType: AuthSyncResource;
  readonly resourceId: string;
  readonly requestHash: Buffer;
}

export function assertReplayMatches(
  operation: AuthSyncOperation,
  expected: ExpectedReplay,
): void {
  if (
    operation.orgId !== expected.orgId ||
    operation.action !== expected.action ||
    operation.resourceType !== expected.resourceType ||
    operation.resourceId !== expected.resourceId ||
    !operation.requestHash.equals(expected.requestHash)
  ) {
    throw new IdempotencyKeyReusedError();
  }
}

export function isExpectedReplayAccessDenial(error: unknown): boolean {
  return (
    error instanceof OrganizationContextInvalidError ||
    error instanceof AdminRequiredError ||
    error instanceof AuthorizationError ||
    error instanceof NotFoundError
  );
}
