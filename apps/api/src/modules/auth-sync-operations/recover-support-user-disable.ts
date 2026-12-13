import type { AuthSyncOperation } from './operation-lifecycle.js';
import type {
  AuthSyncRecoverySummary,
  RecoveryContext,
} from './recovery-context.js';
import { findUserRecoveryContext } from './recovery-repository.js';

export async function recoverSupportUserDisable(
  deps: RecoveryContext,
  operation: AuthSyncOperation,
  ownerToken: string,
): Promise<AuthSyncRecoverySummary> {
  const renewed = await deps.renewBeforeProviderCall(operation, ownerToken);
  const user = await findUserRecoveryContext(
    deps.database,
    operation.resourceId,
  );
  if (
    operation.attribution.caller.type !== 'support' ||
    user?.status !== 'disabled'
  ) {
    await deps.fail(renewed, ownerToken, 'RECOVERY_RESOURCE_INCOMPATIBLE');
    return { operationId: operation.id, outcome: 'failed' };
  }
  await deps.finalizeOperation(
    renewed,
    ownerToken,
    'support.user_disable_recovered',
  );
  return { operationId: operation.id, outcome: 'succeeded' };
}
