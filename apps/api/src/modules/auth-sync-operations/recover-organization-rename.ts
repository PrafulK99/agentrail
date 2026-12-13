import type { AuthSyncOperation } from './operation-lifecycle.js';
import {
  DEFAULT_RETRY_MS,
  RecoveryNeedsOperatorError,
} from './recovery-context.js';
import type {
  AuthSyncRecoverySummary,
  RecoveryContext,
} from './recovery-context.js';
import { ExternalAuthAdapterError } from '../../ports/external-auth-error.js';
import { findOrganizationRecoveryContext } from './recovery-repository.js';

export async function recoverOrganizationRename(
  deps: RecoveryContext,
  operation: AuthSyncOperation,
  ownerToken: string,
): Promise<AuthSyncRecoverySummary> {
  const at = deps.now();
  const renewed = await deps.renewBeforeProviderCall(operation, ownerToken);
  const context = await findOrganizationRecoveryContext(
    deps.database,
    operation.resourceId,
  );
  if (!context || context.status !== 'active') {
    await deps.fail(renewed, ownerToken, 'RECOVERY_RESOURCE_MISSING');
    return { operationId: operation.id, outcome: 'failed' };
  }

  const current = await deps.renewBeforeProviderCall(renewed, ownerToken);
  const external = await deps.externalAuth.getOrganizationByExternalId(
    context.orgId,
  );
  if (
    !external ||
    (context.externalAuthId !== null &&
      external.externalAuthId !== context.externalAuthId)
  ) {
    await deps.reschedule(current, ownerToken, DEFAULT_RETRY_MS);
    return {
      operationId: operation.id,
      outcome: 'operator_required',
      error: new RecoveryNeedsOperatorError(
        external
          ? 'Recovering an organization rename failed: WorkOS holds a different organization under its id'
          : 'Recovering an organization rename failed: WorkOS holds no organization for it',
      ),
    };
  }
  if (external.name === context.name) {
    await deps.finalizeOperation(
      current,
      ownerToken,
      'organization.rename_recovered',
    );
    return { operationId: operation.id, outcome: 'succeeded' };
  }
  let started = await deps.resumeProviderWrite(current, ownerToken, at);
  started = await deps.renewBeforeProviderCall(started, ownerToken);
  const updated = await deps.externalAuth.updateOrganization({
    externalAuthId: external.externalAuthId,
    name: context.name,
  });
  if (
    updated.externalAuthId !== external.externalAuthId ||
    updated.externalId !== context.orgId ||
    updated.name !== context.name
  ) {
    throw new ExternalAuthAdapterError('contract_mismatch');
  }
  await deps.finalizeOperation(
    started,
    ownerToken,
    'organization.rename_recovered',
  );
  return { operationId: operation.id, outcome: 'succeeded' };
}
