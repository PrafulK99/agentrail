import type { DatabaseExecutor } from '@agentrail/db';

import type {
  AuthSyncOperation,
  AuthSyncOperationLifecycle,
} from './operation-lifecycle.js';
import type { ExternalAuthMutationDisposition } from './provider-error-policy.js';

type RecoverableDisposition = Exclude<
  ExternalAuthMutationDisposition,
  { readonly type: 'terminal' }
>;

export function scheduleExternalAuthRecovery(input: {
  readonly database: DatabaseExecutor;
  readonly operations: AuthSyncOperationLifecycle;
  readonly operation: AuthSyncOperation;
  readonly leaseToken: string;
  readonly disposition: RecoverableDisposition;
  readonly now: Date;
}): Promise<AuthSyncOperation> {
  const transition = {
    operationId: input.operation.id,
    leaseToken: input.leaseToken,
    errorCode: input.disposition.errorCode,
    nextAttemptAt: new Date(
      input.now.getTime() + input.disposition.retryAfterMs,
    ),
    now: input.now,
  };
  switch (input.disposition.type) {
    case 'retry_without_send':
    case 'reconcile':
      return input.operations.reschedule(input.database, transition);
    case 'outcome_unknown':
      return input.operations.markOutcomeUnknown(input.database, transition);
  }
}
